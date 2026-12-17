use super::*;
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger as _, MockAuth, MockAuthInvoke},
    token::StellarAssetClient, vec, IntoVal,
};

const UNIT: i128 = 10_000_000;

struct Fixture {
    e: Env,
    guard: Address,
    cfg: Policy,
    admin: Address,
    recipient: Address,
}
impl Fixture {
    fn new() -> Self {
        let e = Env::default();
        e.ledger().with_mut(|l| l.sequence_number = 100);
        let admin = Address::generate(&e);
        let treasury = Address::generate(&e);
        let reviewer = Address::generate(&e);
        let recipient = Address::generate(&e);
        let sac = e.register_stellar_asset_contract_v2(admin.clone());
        sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        let asset = sac.address();
        let cfg = Policy {
            treasury, reviewer, asset,
            recipients: vec![&e, recipient.clone()],
            max_amount: 10_000 * UNIT,
            min_reserve: 2_500 * UNIT,
            review_threshold: 5_000 * UNIT,
        };
        e.mock_all_auths();
        let guard = e.register(FinancialGuard, (cfg.clone(),));
        StellarAssetClient::new(&e, &cfg.asset).mint(&cfg.treasury, &(18_000 * UNIT));
        e.mock_auths(&[]);
        Self { e, guard, cfg, admin, recipient }
    }
    fn client(&self) -> FinancialGuardClient<'_> {
        FinancialGuardClient::new(&self.e, &self.guard)
    }
    fn payment(&self, amount: i128) -> Payment {
        Payment {
            reference: BytesN::from_array(&self.e, &[1; 32]),
            recipient: self.recipient.clone(),
            asset: self.cfg.asset.clone(),
            amount, nonce: 0, valid_until: 105,
        }
    }
    fn balance(&self, address: &Address) -> i128 {
        TokenClient::new(&self.e, &self.cfg.asset).balance(address)
    }
    fn assert_unchanged(&self, p: &Payment) {
        assert_eq!(self.client().next_nonce(), 0);
        assert_eq!(self.balance(&self.cfg.treasury), 18_000 * UNIT);
        assert_eq!(self.balance(&self.recipient), 0);
        assert_eq!(self.client().get_receipt(&p.reference), None);
    }
}

#[test]
fn successful_payment_persists_receipt_and_exact_balances() {
    let f = Fixture::new();
    let p = f.payment(4_200 * UNIT);
    let r = f.client().mock_all_auths().execute(&p);
    assert_eq!(r.amount, p.amount);
    assert_eq!(r.reference, p.reference);
    assert_eq!(r.treasury_after, 13_800 * UNIT);
    assert!(!r.reviewed);
    assert_eq!(f.balance(&f.cfg.treasury), 13_800 * UNIT);
    assert_eq!(f.balance(&f.recipient), 4_200 * UNIT);
    assert_eq!(f.client().get_receipt(&p.reference), Some(r));
    assert_eq!(f.client().next_nonce(), 1);
}

#[test]
fn rejects_wrong_asset() {
    let f = Fixture::new();
    let mut p = f.payment(UNIT);
    p.asset = Address::generate(&f.e);
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::WrongAsset)));
    f.assert_unchanged(&p);
}

#[test]
fn rejects_unapproved_recipient() {
    let f = Fixture::new();
    let mut p = f.payment(UNIT);
    p.recipient = Address::generate(&f.e);
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::RecipientDenied)));
    f.assert_unchanged(&p);
}

#[test]
fn rejects_zero_negative_and_above_cap() {
    let f = Fixture::new();
    for value in [0, -1, 10_000 * UNIT + 1] {
        let p = f.payment(value);
        assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::InvalidAmount)));
        f.assert_unchanged(&p);
    }
}

#[test]
fn reserve_is_checked_against_actual_balance() {
    let f = Fixture::new();
    f.e.mock_all_auths();
    TokenClient::new(&f.e, &f.cfg.asset).transfer(&f.cfg.treasury, f.admin.clone(), &(11_300 * UNIT + 1));
    f.e.mock_auths(&[]);
    let p = f.payment(4_200 * UNIT);
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::ReserveViolation)));
    assert_eq!(f.balance(&f.cfg.treasury), 6_700 * UNIT - 1);
    assert_eq!(f.balance(&f.recipient), 0);
    assert_eq!(f.client().next_nonce(), 0);
    assert_eq!(f.client().get_receipt(&p.reference), None);
}

#[test]
fn exact_reserve_boundary_is_eligible() {
    let f = Fixture::new();
    f.e.mock_all_auths();
    TokenClient::new(&f.e, &f.cfg.asset).transfer(&f.cfg.treasury, f.admin.clone(), &(11_300 * UNIT));
    let r = f.client().mock_all_auths().execute(&f.payment(4_200 * UNIT));
    assert_eq!(r.treasury_after, 2_500 * UNIT);
}

#[test]
fn rejects_unsigned_treasury() {
    let f = Fixture::new();
    let p = f.payment(UNIT);
    assert!(f.client().try_execute(&p).is_err());
    f.assert_unchanged(&p);
}

#[test]
fn threshold_requires_separate_reviewer_even_with_treasury_auth() {
    let f = Fixture::new();
    let p = f.payment(5_000 * UNIT);
    let args = (p.clone(),).into_val(&f.e);
    let transfer_args = (&f.cfg.treasury, &p.recipient, &p.amount).into_val(&f.e);
    let sub = [MockAuthInvoke {
        contract: &f.cfg.asset, fn_name: "transfer", args: transfer_args, sub_invokes: &[],
    }];
    let root = MockAuthInvoke {
        contract: &f.guard, fn_name: "execute", args, sub_invokes: &sub,
    };
    let treasury_only = [MockAuth { address: &f.cfg.treasury, invoke: &root }];
    assert!(f.client().mock_auths(&treasury_only).try_execute(&p).is_err());
    f.assert_unchanged(&p);

    let reviewer_root = MockAuthInvoke {
        contract: &f.guard, fn_name: "execute", args: (p.clone(),).into_val(&f.e), sub_invokes: &[],
    };
    let both = [
        MockAuth { address: &f.cfg.treasury, invoke: &root },
        MockAuth { address: &f.cfg.reviewer, invoke: &reviewer_root },
    ];
    let r = f.client().mock_auths(&both).execute(&p);
    assert!(r.reviewed);
    assert_eq!(f.client().next_nonce(), 1);
}

#[test]
fn rejects_expired_or_excessively_long_validity() {
    let f = Fixture::new();
    let mut p = f.payment(UNIT);
    for invalid in [99, 821] {
        p.valid_until = invalid;
        assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::InvalidExpiry)));
        f.assert_unchanged(&p);
    }
}

#[test]
fn rejects_empty_reference() {
    let f = Fixture::new();
    let mut p = f.payment(UNIT);
    p.reference = BytesN::from_array(&f.e, &[0; 32]);
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::InvalidReference)));
    f.assert_unchanged(&p);
}

#[test]
fn rejects_replay_and_duplicate_business_reference() {
    let f = Fixture::new();
    let mut p = f.payment(UNIT);
    f.client().mock_all_auths().execute(&p);
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::InvalidNonce)));
    p.nonce = 1;
    assert_eq!(f.client().mock_all_auths().try_execute(&p), Err(Ok(GuardError::DuplicateReference)));
    assert_eq!(f.client().next_nonce(), 1);
    assert_eq!(f.balance(&f.recipient), UNIT);
}

#[test]
fn transfer_failure_rolls_back_nonce_and_receipt() {
    let f = Fixture::new();
    let p = f.payment(UNIT);
    // SAC authorization can be revoked by its admin. Transfer cannot complete.
    f.e.mock_all_auths();
    StellarAssetClient::new(&f.e, &f.cfg.asset).set_authorized(&f.recipient, &false);
    assert!(f.client().mock_all_auths().try_execute(&p).is_err());
    f.assert_unchanged(&p);
}

#[test]
#[should_panic]
fn rejects_same_treasury_and_reviewer() {
    let f = Fixture::new();
    let mut cfg = f.cfg;
    cfg.reviewer = cfg.treasury.clone();
    f.e.mock_all_auths();
    f.e.register(FinancialGuard, (cfg,));
}

#[test]
#[should_panic]
fn rejects_duplicate_recipients() {
    let f = Fixture::new();
    let mut cfg = f.cfg;
    cfg.recipients.push_back(f.recipient.clone());
    f.e.mock_all_auths();
    f.e.register(FinancialGuard, (cfg,));
}

#[test]
#[should_panic]
fn rejects_unregistered_asset() {
    let f = Fixture::new();
    let mut cfg = f.cfg;
    cfg.asset = Address::generate(&f.e);
    f.e.mock_all_auths();
    f.e.register(FinancialGuard, (cfg,));
}
