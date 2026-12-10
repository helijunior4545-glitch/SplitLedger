use aiken/collection/list
use cardano/address.{Address, VerificationKey}
use cardano/assets
use cardano/transaction.{Input, Output, OutputReference, Transaction}
use contracts_library/authorization

pub type Invoice {
  agency: Address,
  collaborator: Address,
  agency_payout: Int,
  collaborator_payout: Int,
}

pub type InvoiceAction {
  Settle
  Cancel
}

fn paid_to(outputs: List<Output>, recipient: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == recipient {
        total + assets.lovelace_of(output.value)
      } else {
        total
      }
    },
  )
}

validator settlement {
  spend(
    datum: Option<Invoice>,
    action: InvoiceAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(invoice) = datum
    expect VerificationKey(_) = invoice.agency.payment_credential
    expect Some(own) = list.find(
      tx.inputs,
      fn(input: Input) { input.output_reference == own_ref },
    )
    let deposit = assets.lovelace_of(own.output.value)
    let credential = own.output.address.payment_credential
    let invoice_inputs = list.filter(
      tx.inputs,
      fn(input) { input.output.address.payment_credential == credential },
    )
    let agency_paid = paid_to(tx.outputs, invoice.agency)

    and {
      deposit > 0,
      own.output.value == assets.from_lovelace(deposit),
      list.length(invoice_inputs) == 1,
      when action is {
        Settle -> and {
            invoice.agency != invoice.collaborator,
            invoice.agency_payout > 0,
            invoice.collaborator_payout > 0,
            agency_paid >= deposit + invoice.agency_payout,
            paid_to(tx.outputs, invoice.collaborator) >= invoice.collaborator_payout,
          }
        Cancel -> and {
            authorization.is_authorized(
              invoice.agency.payment_credential,
              tx.extra_signatories,
              tx.withdrawals,
            ),
            agency_paid >= deposit,
          }
      },
    }
  }

  else(_) {
    fail
  }
}

const agency_key = #"11111111111111111111111111111111111111111111111111111111"

const collaborator_key =
  #"22222222222222222222222222222222222222222222222222222222"

fn fixture_invoice() -> Invoice {
  Invoice {
    agency: address.from_verification_key(agency_key),
    collaborator: address.from_verification_key(collaborator_key),
    agency_payout: 5_000_000,
    collaborator_payout: 3_000_000,
  }
}

fn fixture_output(recipient: Address, lovelace: Int) -> Output {
  Output {
    address: recipient,
    value: assets.from_lovelace(lovelace),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn fixture_input(index: Int) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
      output_index: index,
    },
    output: fixture_output(
      address.from_script(
        #"44444444444444444444444444444444444444444444444444444444",
      ),
      2_000_000,
    ),
  }
}

test settles_with_both_payouts_and_deposit_refund() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [
      fixture_output(invoice.agency, 7_000_000),
      fixture_output(invoice.collaborator, 3_000_000),
    ],
  }
  settlement.spend(Some(invoice), Settle, own.output_reference, tx)
}

test rejects_changed_recipient() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [fixture_output(invoice.agency, 10_000_000)],
  }
  !settlement.spend(Some(invoice), Settle, own.output_reference, tx)
}

test rejects_insufficient_payout() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [
      fixture_output(invoice.agency, 7_000_000),
      fixture_output(invoice.collaborator, 2_999_999),
    ],
  }
  !settlement.spend(Some(invoice), Settle, own.output_reference, tx)
}

test rejects_multiple_invoice_inputs() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own, fixture_input(1)],
    outputs: [
      fixture_output(invoice.agency, 7_000_000),
      fixture_output(invoice.collaborator, 3_000_000),
    ],
  }
  !settlement.spend(Some(invoice), Settle, own.output_reference, tx)
}

test cancels_with_agency_authorization_and_deposit_refund() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [fixture_output(invoice.agency, 2_000_000)],
    extra_signatories: [agency_key],
  }
  settlement.spend(Some(invoice), Cancel, own.output_reference, tx)
}

test rejects_cancellation_without_agency_authorization() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [fixture_output(invoice.agency, 2_000_000)],
  }
  !settlement.spend(Some(invoice), Cancel, own.output_reference, tx)
}

test rejects_cancellation_without_full_deposit_refund() {
  let invoice = fixture_invoice()
  let own = fixture_input(0)
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [own],
    outputs: [fixture_output(invoice.agency, 1_999_999)],
    extra_signatories: [agency_key],
  }
  !settlement.spend(Some(invoice), Cancel, own.output_reference, tx)
}
