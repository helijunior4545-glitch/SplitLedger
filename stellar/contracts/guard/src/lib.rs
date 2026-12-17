#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token::TokenClient,
    Address, BytesN, Env, Executable, Vec,
};

const MAX_RECIPIENTS: u32 = 32;
const MAX_VALIDITY_LEDGERS: u32 = 720;
const TTL_TARGET: u32 = 120_960;
const TTL_THRESHOLD: u32 = 17_280;

/// Immutable, per-deployment policy. All amounts are in smallest token units.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub treasury: Address,
    pub reviewer: Address,
    pub asset: Address,
    pub recipients: Vec<Address>,
    pub max_amount: i128,
    pub min_reserve: i128,
    pub review_threshold: i128,
}

/// The signed invocation binds every field, including the contract-specific nonce.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payment {
    pub reference: BytesN<32>,
    pub recipient: Address,
    pub asset: Address,
    pub amount: i128,
    pub nonce: u64,
    pub valid_until: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub nonce: u64,
    pub reference: BytesN<32>,
    pub recipient: Address,
    pub asset: Address,
    pub amount: i128,
    pub treasury: Address,
    pub treasury_after: i128,
    pub reviewed: bool,
    pub ledger: u32,
}

#[contracttype]
enum Key {
    Policy,
    NextNonce,
    Reference(BytesN<32>),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum GuardError {
    InvalidPolicy = 1,
    NotInitialized = 2,
    WrongAsset = 3,
    RecipientDenied = 4,
    InvalidAmount = 5,
    ReserveViolation = 6,
    InvalidNonce = 7,
    InvalidExpiry = 8,
    DuplicateReference = 9,
    BalanceMismatch = 10,
    Arithmetic = 11,
    InvalidReference = 12,
}

#[contractevent]
pub struct PaymentSettled {
    #[topic]
    pub reference: BytesN<32>,
    #[topic]
    pub nonce: u64,
    pub recipient: Address,
    pub asset: Address,
    pub treasury: Address,
    pub amount: i128,
    pub treasury_after: i128,
    pub reviewed: bool,
    pub ledger: u32,
}

#[contract]
pub struct FinancialGuard;

fn ttl(e: &Env) -> (u32, u32) {
    let target = TTL_TARGET.min(e.storage().max_ttl());
    (TTL_THRESHOLD.min(target), target)
}

fn extend_instance(e: &Env) {
    let (threshold, target) = ttl(e);
    e.storage().instance().extend_ttl(threshold, target);
}

fn policy(e: &Env) -> Result<Policy, GuardError> {
    e.storage().instance().get(&Key::Policy).ok_or(GuardError::NotInitialized)
}

fn nonce(e: &Env) -> Result<u64, GuardError> {
    e.storage().instance().get(&Key::NextNonce).ok_or(GuardError::NotInitialized)
}

#[contractimpl]
impl FinancialGuard {
    /// The host invokes the constructor once during deployment, not as a normal call.
    /// Only a built-in seven-decimal Stellar Asset Contract (SAC) is allowed.
    pub fn __constructor(e: Env, config: Policy) {
        if config.treasury == config.reviewer
            || config.treasury == e.current_contract_address()
            || config.reviewer == e.current_contract_address()
            || config.max_amount <= 0
            || config.min_reserve < 0
            || config.review_threshold <= 0
            || config.review_threshold > config.max_amount
            || config.recipients.is_empty()
            || config.recipients.len() > MAX_RECIPIENTS
        {
            panic_with_error!(&e, GuardError::InvalidPolicy);
        }

        for i in 0..config.recipients.len() {
            let recipient = config.recipients.get(i).unwrap();
            if recipient == config.treasury || recipient == e.current_contract_address() {
                panic_with_error!(&e, GuardError::InvalidPolicy);
            }
            for j in 0..i {
                if config.recipients.get(j) == Some(recipient.clone()) {
                    panic_with_error!(&e, GuardError::InvalidPolicy);
                }
            }
        }
        if !matches!(config.asset.executable(), Some(Executable::StellarAsset))
            || TokenClient::new(&e, &config.asset).decimals() != 7
        {
            panic_with_error!(&e, GuardError::InvalidPolicy);
        }
        // A deployment cannot nominate an unwilling treasury as an authentic guard.
        config.treasury.require_auth();
        e.storage().instance().set(&Key::Policy, &config);
        e.storage().instance().set(&Key::NextNonce, &0u64);
        extend_instance(&e);
    }

    pub fn get_policy(e: Env) -> Result<Policy, GuardError> {
        policy(&e)
    }

    pub fn next_nonce(e: Env) -> Result<u64, GuardError> {
        nonce(&e)
    }

    /// Persistent reference records are never deliberately deleted.
    /// Archived entries must be restored; missing instance state never defaults to zero.
    pub fn get_receipt(e: Env, reference: BytesN<32>) -> Option<Receipt> {
        e.storage().persistent().get(&Key::Reference(reference))
    }

    /// Non-custodial transfer from the configured treasury using its real token balance.
    /// Both signatures authorize this exact invocation. The token transfer also requires
    /// treasury authorization through its nested invocation. No unsigned approval flag.
    pub fn execute(e: Env, payment: Payment) -> Result<Receipt, GuardError> {
        let cfg = policy(&e)?;
        let expected = nonce(&e)?;
        let current_ledger = e.ledger().sequence();

        if payment.asset != cfg.asset {
            return Err(GuardError::WrongAsset);
        }
        if !cfg.recipients.contains(&payment.recipient) {
            return Err(GuardError::RecipientDenied);
        }
        if payment.amount <= 0 || payment.amount > cfg.max_amount {
            return Err(GuardError::InvalidAmount);
        }
        if payment.nonce != expected {
            return Err(GuardError::InvalidNonce);
        }
        if payment.valid_until < current_ledger
            || payment.valid_until.saturating_sub(current_ledger) > MAX_VALIDITY_LEDGERS
        {
            return Err(GuardError::InvalidExpiry);
        }
        if payment.reference == BytesN::from_array(&e, &[0; 32]) {
            return Err(GuardError::InvalidReference);
        }
        let reference_key = Key::Reference(payment.reference.clone());
        if e.storage().persistent().has(&reference_key) {
            return Err(GuardError::DuplicateReference);
        }

        cfg.treasury.require_auth();
        let reviewed = payment.amount >= cfg.review_threshold;
        if reviewed {
            cfg.reviewer.require_auth();
        }

        let token = TokenClient::new(&e, &cfg.asset);
        let before = token.balance(&cfg.treasury);
        let beneficiary_before = token.balance(&payment.recipient);
        if before < payment.amount || beneficiary_before < 0 {
            return Err(GuardError::ReserveViolation);
        }
        let after = before.checked_sub(payment.amount).ok_or(GuardError::Arithmetic)?;
        if after < cfg.min_reserve {
            return Err(GuardError::ReserveViolation);
        }
        let beneficiary_after = beneficiary_before.checked_add(payment.amount).ok_or(GuardError::Arithmetic)?;
        let next = expected.checked_add(1).ok_or(GuardError::Arithmetic)?;

        // State and token changes belong to one invocation: a later error reverts both.
        e.storage().instance().set(&Key::NextNonce, &next);
        token.transfer(&cfg.treasury, payment.recipient.clone(), &payment.amount);
        if token.balance(&cfg.treasury) != after
            || token.balance(&payment.recipient) != beneficiary_after
        {
            return Err(GuardError::BalanceMismatch);
        }

        let receipt = Receipt {
            nonce: expected,
            reference: payment.reference,
            recipient: payment.recipient,
            asset: cfg.asset,
            amount: payment.amount,
            treasury: cfg.treasury,
            treasury_after: after,
            reviewed,
            ledger: current_ledger,
        };
        e.storage().persistent().set(&reference_key, &receipt);
        let (threshold, target) = ttl(&e);
        e.storage().persistent().extend_ttl(&reference_key, threshold, target);
        extend_instance(&e);

        PaymentSettled {
            reference: receipt.reference.clone(),
            nonce: receipt.nonce,
            recipient: receipt.recipient.clone(),
            asset: receipt.asset.clone(),
            treasury: receipt.treasury.clone(),
            amount: receipt.amount,
            treasury_after: receipt.treasury_after,
            reviewed: receipt.reviewed,
            ledger: receipt.ledger,
        }.publish(&e);
        Ok(receipt)
    }
}

#[cfg(test)]
mod test;
