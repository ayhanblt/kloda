//! Weighted bounded concurrency scheduler (Parça C parity).
//!
//! - Items `> 16 MiB` or marked `is_heavy_hint` consume all permits (`max_concurrency`).
//! - Lowercased `conflict_keys` serialize colliding light items without head-of-line
//!   blocking non-conflicting light items behind them.
//! - A heavy item at the front of the queue acts as an anti-starvation barrier.
//! - Fatal errors halt new dispatches immediately while allowing in-flight items to drain.

use crate::types::{DestinationFamily, EngineError, classify_error};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};

pub const HEAVY_THRESHOLD_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_BATCH_TICKETS: usize = 65_536;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkTicket {
    pub item_id: String,
    pub conflict_keys: Vec<String>,
    pub size_bytes: u64,
    pub is_heavy_hint: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PoolSummary {
    pub dispatched_count: u64,
    pub completed_count: u64,
    pub non_fatal_error: Option<String>,
    pub fatal_error: Option<String>,
}

struct ActiveTicket {
    cost: usize,
    keys: Vec<String>,
}

struct QueuedTicket {
    item_id: String,
    cost: usize,
    keys: Vec<String>,
}

pub struct BatchScheduler {
    family: DestinationFamily,
    max_concurrency: usize,
    available_permits: usize,
    in_flight_keys: HashSet<String>,
    in_flight: HashMap<String, ActiveTicket>,
    seen_ids: HashSet<String>,
    queue: VecDeque<QueuedTicket>,
    end_of_input: bool,
    dispatched_count: u64,
    completed_count: u64,
    non_fatal_error: Option<String>,
    fatal_error: Option<String>,
}

impl BatchScheduler {
    pub fn new(family: DestinationFamily, max_concurrency: usize) -> Self {
        let limit = max_concurrency.max(1);
        Self {
            family,
            max_concurrency: limit,
            available_permits: limit,
            in_flight_keys: HashSet::new(),
            in_flight: HashMap::new(),
            seen_ids: HashSet::new(),
            queue: VecDeque::new(),
            end_of_input: false,
            dispatched_count: 0,
            completed_count: 0,
            non_fatal_error: None,
            fatal_error: None,
        }
    }

    pub fn enqueue(&mut self, tickets: Vec<WorkTicket>) -> Result<(), EngineError> {
        if self.end_of_input
            || self.seen_ids.len().saturating_add(tickets.len()) > MAX_BATCH_TICKETS
        {
            return Err(EngineError::invalid_request());
        }
        for ticket in tickets {
            if ticket.item_id.is_empty()
                || ticket.item_id.len() > 255
                || ticket.item_id.bytes().any(|b| b == 0)
                || !self.seen_ids.insert(ticket.item_id.clone())
            {
                return Err(EngineError::invalid_request());
            }
            let cost = if ticket.is_heavy_hint || ticket.size_bytes > HEAVY_THRESHOLD_BYTES {
                self.max_concurrency
            } else {
                1
            };
            let mut key_set = HashSet::new();
            let mut keys = Vec::new();
            for raw in ticket.conflict_keys {
                let normalized = raw.to_lowercase();
                if !normalized.is_empty() && key_set.insert(normalized.clone()) {
                    keys.push(normalized);
                }
            }
            self.queue.push_back(QueuedTicket {
                item_id: ticket.item_id,
                cost,
                keys,
            });
        }
        Ok(())
    }

    pub fn mark_end_of_input(&mut self) {
        self.end_of_input = true;
    }

    pub fn pop_dispatchable(&mut self) -> Vec<String> {
        if self.fatal_error.is_some() {
            return Vec::new();
        }
        let mut dispatched = Vec::new();
        let mut index = 0;
        while index < self.queue.len() && self.available_permits > 0 {
            let item = &self.queue[index];
            let is_heavy = item.cost == self.max_concurrency;
            let fits_permits = self.available_permits >= item.cost;
            let keys_free = item.keys.iter().all(|k| !self.in_flight_keys.contains(k));

            if fits_permits && keys_free {
                let taken = self.queue.remove(index).expect("index verified in bounds");
                self.available_permits -= taken.cost;
                for key in &taken.keys {
                    self.in_flight_keys.insert(key.clone());
                }
                self.in_flight.insert(
                    taken.item_id.clone(),
                    ActiveTicket {
                        cost: taken.cost,
                        keys: taken.keys,
                    },
                );
                self.dispatched_count += 1;
                dispatched.push(taken.item_id);
                continue;
            }
            // Anti-starvation barrier: do not let lighter items bypass a queued heavy item.
            if is_heavy {
                break;
            }
            index += 1;
        }
        dispatched
    }

    pub fn complete_item(
        &mut self,
        item_id: &str,
        error_code: Option<&str>,
    ) -> Result<(), EngineError> {
        let active = self
            .in_flight
            .remove(item_id)
            .ok_or_else(EngineError::invalid_request)?;
        self.available_permits += active.cost;
        for key in &active.keys {
            self.in_flight_keys.remove(key);
        }
        self.completed_count += 1;
        if let Some(code) = error_code {
            let class = classify_error(self.family, code);
            if class.is_fatal_in_pool {
                if self.fatal_error.is_none() {
                    self.fatal_error = Some(code.to_string());
                }
            } else {
                self.non_fatal_error = Some(code.to_string());
            }
        }
        Ok(())
    }

    pub fn is_drained(&self) -> bool {
        self.in_flight.is_empty()
            && (self.fatal_error.is_some() || (self.end_of_input && self.queue.is_empty()))
    }

    pub fn in_flight_count(&self) -> usize {
        self.in_flight.len()
    }

    pub fn fatal_error(&self) -> Option<&str> {
        self.fatal_error.as_deref()
    }

    pub fn summary(&self) -> PoolSummary {
        PoolSummary {
            dispatched_count: self.dispatched_count,
            completed_count: self.completed_count,
            non_fatal_error: self.non_fatal_error.clone(),
            fatal_error: self.fatal_error.clone(),
        }
    }
}
