use super::*;
use crate::backup_layout::PathRecord;
use std::io::ErrorKind;

fn visible_file_missing(dirs: &Directories, record: &PathRecord) -> Result<bool> {
    if record.folder.is_empty() || record.filename.is_empty() {
        return Ok(false);
    }
    match dirs.peer.symlink_metadata(&record.folder) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(true),
        Err(error) => return Err(backup_root::target_error(error).into()),
        Ok(_) => (),
    }
    let dir = dirs.visible_dir(&record.folder, false)?;
    match dir.symlink_metadata(&record.filename) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        Err(error) => Err(backup_root::target_error(error).into()),
        Ok(_) => Ok(false),
    }
}

fn purge_objects_entry(dirs: &Directories, id: &str) -> Result<()> {
    let objects = crate::backup_layout::objects_dir(dirs, true, false)?;
    for name in [format!("{id}.media"), format!(".kloda-{id}.keep")] {
        match objects.remove_file(&name) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::NotFound => (),
            Err(error) => return Err(backup_root::target_error(error).into()),
        }
    }
    backup_root::sync_dir(&objects)?;
    Ok(())
}

fn mark_externally_deleted(
    store: &Store,
    dirs: &Directories,
    id: &str,
    items: &BTreeMap<String, Item>,
    graph: Option<&photos::Graph>,
) -> Result<()> {
    let time = now()?;
    let affected_manifests: Vec<(String, String, Option<String>)> = graph
        .map(|g| {
            g.dependencies
                .iter()
                .filter(|(m_id, deps)| {
                    deps.iter().any(|d| d == id) && items.get(*m_id).is_some_and(active)
                })
                .filter_map(|(m_id, deps)| {
                    let json = serde_json::to_string(deps).ok()?;
                    let sig = g.signatures.get(m_id).cloned();
                    Some((m_id.clone(), json, sig))
                })
                .collect()
        })
        .unwrap_or_default();

    store
        .conn
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(rows::storage)?;
    let write_res: Result<()> = (|| {
        store
            .conn
            .execute(
                "INSERT INTO backup_deletions(id,deleted_at,expires_at,phase,dependencies,photo_signature) \
                 VALUES(?1,?2,?3,6,'[]',NULL) \
                 ON CONFLICT(id) DO UPDATE SET deleted_at=excluded.deleted_at,expires_at=excluded.expires_at,phase=6",
                params![id, time, time],
            )
            .map_err(rows::storage)?;
        for (m_id, deps_json, sig) in &affected_manifests {
            store
                .conn
                .execute(
                    "INSERT INTO backup_deletions(id,deleted_at,expires_at,phase,dependencies,photo_signature) \
                     VALUES(?1,?2,?3,6,?4,?5) \
                     ON CONFLICT(id) DO UPDATE SET deleted_at=excluded.deleted_at,expires_at=excluded.expires_at,phase=6,dependencies=excluded.dependencies,photo_signature=excluded.photo_signature",
                    params![m_id, time, time, deps_json, sig],
                )
                .map_err(rows::storage)?;
        }
        Ok(())
    })();
    match write_res {
        Ok(()) => {
            store.conn.execute_batch("COMMIT").map_err(rows::storage)?;
        }
        Err(error) => {
            let _ = store.conn.execute_batch("ROLLBACK");
            return Err(error);
        }
    }

    purge_objects_entry(dirs, id)?;
    for (m_id, _, _) in &affected_manifests {
        purge_objects_entry(dirs, m_id)?;
    }
    Ok(())
}

pub(crate) fn reconcile_external_delete(
    store: &Store,
    dirs: &Directories,
    entry: &Entry,
) -> Result<bool> {
    if entry.operation.state != OperationState::Completed {
        return Ok(false);
    }
    let Some(record) = crate::backup_layout::lookup(&store.conn, &entry.operation.id)? else {
        return Ok(false);
    };
    if !visible_file_missing(dirs, &record)? {
        return Ok(false);
    }
    let items = load(store)?;
    let graph = photos::graph(store, &items).ok();
    mark_externally_deleted(store, dirs, &entry.operation.id, &items, graph.as_ref())?;
    Ok(true)
}

pub(crate) fn reconcile_all_active(store: &Store) -> Result<()> {
    let items = load(store)?;
    let graph = photos::graph(store, &items).ok();
    let mut reconciled = BTreeSet::new();
    for (id, item) in &items {
        if !active(item) || reconciled.contains(id) {
            continue;
        }
        let Some(record) = crate::backup_layout::lookup(&store.conn, id)? else {
            continue;
        };
        // If backup root / external drive is unavailable, never mark items deleted.
        let Ok(dirs) = directories(store, item) else {
            continue;
        };
        if visible_file_missing(&dirs, &record).unwrap_or(false) {
            mark_externally_deleted(store, &dirs, id, &items, graph.as_ref())?;
            reconciled.insert(id.clone());
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "backup_retention_external_tests.rs"]
mod tests;
