use crate::error::Result;
use crate::key::Spki;
use crate::remote_crypto::{sign_signal_request, spki_b64};
use rustls::sign::SigningKey;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[path = "remote_signal_http.rs"]
mod http;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IceServerInfo {
    pub(crate) urls: Vec<String>,
    #[serde(default)]
    pub(crate) username: Option<String>,
    #[serde(default)]
    pub(crate) credential: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PolledOffer {
    pub(crate) session_id: String,
    #[allow(dead_code)]
    pub(crate) spki_fp: String,
    pub(crate) payload_b64: String,
    #[allow(dead_code)]
    pub(crate) created_at: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PolledAnswer {
    #[allow(dead_code)]
    pub(crate) session_id: String,
    #[allow(dead_code)]
    pub(crate) spki_fp: String,
    pub(crate) payload_b64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnTicketReply {
    pub(crate) turn_capped: bool,
    pub(crate) ice_servers: Vec<IceServerInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChallengeReply {
    nonce: String,
    challenge_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PollReply {
    offers: Vec<PolledOffer>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnswerPollReply {
    answer: Option<PolledAnswer>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfferReply {
    ice_servers: Vec<IceServerInfo>,
}

async fn challenge(base: &str, pair_tag: &str, role: &str, spki: &Spki) -> Result<ChallengeReply> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
    }
    http::post_json(
        base,
        "/v1/signal/challenge",
        &Req {
            pair_tag,
            role,
            spki_der_b64: spki_b64(spki),
        },
    )
    .await
}

pub(crate) async fn poll_offers(
    base: &str,
    pair_tag: &str,
    spki: &Spki,
    key: &Arc<dyn SigningKey>,
) -> Result<Vec<PolledOffer>> {
    let ch = challenge(base, pair_tag, "pc", spki).await?;
    let sig = sign_signal_request(key, "poll", pair_tag, "pc", &ch.nonce, "")?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
        challenge_token: &'a str,
        signature_b64: String,
    }
    let reply: PollReply = http::post_json(
        base,
        "/v1/signal/poll",
        &Req {
            pair_tag,
            role: "pc",
            spki_der_b64: spki_b64(spki),
            challenge_token: &ch.challenge_token,
            signature_b64: sig,
        },
    )
    .await?;
    Ok(reply.offers)
}

pub(crate) async fn post_offer(
    base: &str,
    pair_tag: &str,
    session_id: &str,
    payload_b64: &str,
    spki: &Spki,
    key: &Arc<dyn SigningKey>,
) -> Result<Vec<IceServerInfo>> {
    let ch = challenge(base, pair_tag, "phone", spki).await?;
    let action_body = format!("{session_id}\n{payload_b64}");
    let sig = sign_signal_request(key, "offer", pair_tag, "phone", &ch.nonce, &action_body)?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
        challenge_token: &'a str,
        signature_b64: String,
        session_id: &'a str,
        payload_b64: &'a str,
    }
    let reply: OfferReply = http::post_json(
        base,
        "/v1/signal/offer",
        &Req {
            pair_tag,
            role: "phone",
            spki_der_b64: spki_b64(spki),
            challenge_token: &ch.challenge_token,
            signature_b64: sig,
            session_id,
            payload_b64,
        },
    )
    .await?;
    Ok(reply.ice_servers)
}

pub(crate) async fn post_answer(
    base: &str,
    pair_tag: &str,
    session_id: &str,
    payload_b64: &str,
    spki: &Spki,
    key: &Arc<dyn SigningKey>,
) -> Result<Vec<IceServerInfo>> {
    let ch = challenge(base, pair_tag, "pc", spki).await?;
    let action_body = format!("{session_id}\n{payload_b64}");
    let sig = sign_signal_request(key, "answer", pair_tag, "pc", &ch.nonce, &action_body)?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
        challenge_token: &'a str,
        signature_b64: String,
        session_id: &'a str,
        payload_b64: &'a str,
    }
    let reply: OfferReply = http::post_json(
        base,
        "/v1/signal/answer",
        &Req {
            pair_tag,
            role: "pc",
            spki_der_b64: spki_b64(spki),
            challenge_token: &ch.challenge_token,
            signature_b64: sig,
            session_id,
            payload_b64,
        },
    )
    .await?;
    Ok(reply.ice_servers)
}

pub(crate) async fn poll_answer(
    base: &str,
    pair_tag: &str,
    session_id: &str,
    spki: &Spki,
    key: &Arc<dyn SigningKey>,
) -> Result<Option<PolledAnswer>> {
    let ch = challenge(base, pair_tag, "phone", spki).await?;
    let sig = sign_signal_request(key, "answer-poll", pair_tag, "phone", &ch.nonce, session_id)?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
        challenge_token: &'a str,
        signature_b64: String,
        session_id: &'a str,
    }
    let reply: AnswerPollReply = http::post_json(
        base,
        "/v1/signal/answer-poll",
        &Req {
            pair_tag,
            role: "phone",
            spki_der_b64: spki_b64(spki),
            challenge_token: &ch.challenge_token,
            signature_b64: sig,
            session_id,
        },
    )
    .await?;
    Ok(reply.answer)
}

pub(crate) async fn request_turn_ticket(
    base: &str,
    pair_tag: &str,
    role: &str,
    session_id: &str,
    spki: &Spki,
    key: &Arc<dyn SigningKey>,
) -> Result<TurnTicketReply> {
    let ch = challenge(base, pair_tag, role, spki).await?;
    let sig = sign_signal_request(key, "turn-ticket", pair_tag, role, &ch.nonce, session_id)?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Req<'a> {
        pair_tag: &'a str,
        role: &'a str,
        spki_der_b64: String,
        challenge_token: &'a str,
        signature_b64: String,
        session_id: &'a str,
    }
    http::post_json(
        base,
        "/v1/signal/turn-ticket",
        &Req {
            pair_tag,
            role,
            spki_der_b64: spki_b64(spki),
            challenge_token: &ch.challenge_token,
            signature_b64: sig,
            session_id,
        },
    )
    .await
}
