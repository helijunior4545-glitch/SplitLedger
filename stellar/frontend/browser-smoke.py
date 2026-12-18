"""Manual browser regression against a disposable local IAM-enabled database only.
Run from any directory: python stellar/frontend/browser-smoke.py
Optional BROWSER_EXECUTABLE and SMOKE_ORIGIN (loopback only).
Requires the Python playwright package and a compatible Chromium installation.
"""
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = os.environ.get("SMOKE_ORIGIN", "http://127.0.0.1:18080")
URL = urlsplit(ORIGIN)
assert URL.scheme == "http" and URL.hostname in ("127.0.0.1", "localhost")
assert not URL.username and not URL.password and not URL.path and not URL.query and not URL.fragment


def node(source, data=None):
    result = subprocess.run(
        ["node", "--input-type=module", "-e", source],
        cwd=ROOT, input=json.dumps(data), text=True, capture_output=True, check=True,
    )
    return json.loads(result.stdout)


def key():
    return node(
        "import {Keypair} from '@stellar/stellar-sdk';"
        "const k=Keypair.random();console.log(JSON.stringify({address:k.publicKey(),seed:k.secret()}))"
    )


def signature(k, message):
    return node(
        "import {Keypair} from '@stellar/stellar-sdk';import {createHash} from 'node:crypto';"
        "import {readFileSync} from 'node:fs';const {seed,message}=JSON.parse(readFileSync(0,'utf8'));"
        "const k=Keypair.fromSecret(seed);console.log(JSON.stringify(Buffer.from("
        "k.sign(createHash('sha256').update('Stellar Signed Message:\\n').update(message).digest())).toString('base64')))",
        {"seed": k["seed"], "message": message},
    )


with sync_playwright() as p:
    launch = {"args": ["--disable-dev-shm-usage"]}
    if os.getenv("BROWSER_EXECUTABLE"):
        launch["executable_path"] = os.environ["BROWSER_EXECUTABLE"]
    browser = p.chromium.launch(**launch)
    errors = []

    def page(mobile=False):
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844} if mobile else {"width": 1440, "height": 900},
            is_mobile=mobile, has_touch=mobile, device_scale_factor=1,
        )
        pg = ctx.new_page()
        pg.on("pageerror", lambda error: errors.append(str(error)))
        pg.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        pg.goto(ORIGIN + "/enterprise/")
        expect(pg.get_by_role("button", name="Connect Stellar wallet")).to_be_visible(timeout=10000)
        return pg

    def login(pg, k):
        pg.get_by_role("button", name="Use an external SEP-53 signer").click()
        pg.get_by_label("Stellar public address").fill(k["address"])
        pg.get_by_role("button", name="Generate challenge").click()
        field = pg.get_by_label("Sign this exact message")
        expect(field).to_be_visible()
        pg.get_by_label("Base64 signature").fill(signature(k, field.input_value()))
        pg.get_by_role("button", name="Verify and sign in").click()
        expect(pg.get_by_role("heading", name="Your organizations")).to_be_visible()

    owner = page()
    owner.get_by_role("button", name="Evaluate policy").click()
    expect(owner.get_by_text("eligible", exact=True)).to_be_visible()
    login(owner, key())
    owner.get_by_label("New organization").fill("Orbit Treasury")
    owner.get_by_role("button", name="Create", exact=True).click()
    expect(owner.get_by_role("heading", name="Orbit Treasury")).to_be_visible()
    owner.get_by_role("button", name="+ New workspace").click()
    expect(owner.get_by_role("heading", name="Payment requests", exact=True)).to_be_visible()

    def invite(k, role):
        owner.get_by_role("button", name="Members", exact=True).click()
        owner.get_by_label("Stellar address").fill(k["address"])
        owner.get_by_label("Role", exact=True).select_option(role)
        owner.get_by_role("button", name="Create invitation").click()
        field = owner.get_by_label("One-time invitation code")
        expect(field).to_be_visible()
        return field.input_value()

    requester_key = key()
    code = invite(requester_key, "requester")
    requester = page()
    login(requester, requester_key)
    requester.get_by_label("Join by invitation").fill(code)
    requester.get_by_role("button", name="Accept", exact=True).click()
    expect(requester.get_by_role("heading", name="New payment request")).to_be_visible()
    requester.get_by_label("Reference", exact=True).fill("BROWSER-1")
    requester.get_by_label("Amount (DEMO_USDC)").fill("5000")
    requester.get_by_role("button", name="Submit request").click()
    expect(requester.get_by_text("pending review", exact=True)).to_be_visible()
    reviewer_key = key()
    code = invite(reviewer_key, "reviewer")
    reviewer = page()
    login(reviewer, reviewer_key)
    reviewer.get_by_label("Join by invitation").fill(code)
    reviewer.get_by_role("button", name="Accept", exact=True).click()
    expect(reviewer.get_by_role("button", name="Approve", exact=True)).to_be_visible()
    reviewer.get_by_role("button", name="Approve", exact=True).click()
    expect(reviewer.get_by_text("ready for signing", exact=True)).to_be_visible()
    owner.get_by_role("button", name="Audit log").click()
    expect(owner.get_by_text("payment reviewed", exact=True)).to_be_visible()

    mobile = page(mobile=True)
    assert mobile.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if os.getenv("SMOKE_SCREENSHOTS"):
        target = Path(os.environ["SMOKE_SCREENSHOTS"])
        target.mkdir(parents=True, exist_ok=True)
        owner.screenshot(path=str(target / "enterprise-audit.png"), full_page=True)
        mobile.screenshot(path=str(target / "enterprise-mobile.png"), full_page=True)
    assert not errors, errors
    print("Browser checks passed: sandbox, 3 identities, invitation, request, review, audit, responsive; no console errors.")
    browser.close()
