"""Who may use LoreIQ: this Mac, a paired device, or neither (access.py)."""

import socket

import pytest
from conftest import MAC_LAN_ADDRESS, MAC_NAME, REMOTE_ADDRESS

from loreiq_core import access
from loreiq_core.access import COOKIE, COOKIE_MAX_AGE, host_of, lan_enabled, qr_svg
from loreiq_core.settings import Settings

LAN = {"host": "0.0.0.0"}


def campaign(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]


# --- Turning it on --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("host", "on"),
    [("127.0.0.1", False), ("localhost", False), ("::1", False), ("0.0.0.0", True)],
)
def test_lan_access_is_on_only_when_listening_beyond_this_mac(host, on):
    assert lan_enabled(Settings(host=host)) is on


@pytest.mark.parametrize(
    ("header", "host"),
    [
        ("127.0.0.1:8000", "127.0.0.1"),
        ("localhost", "localhost"),
        ("[::1]:8000", "::1"),
        ("Bobs-Mac.local:8000", "Bobs-Mac.local"),
        ("::1", "::1"),
    ],
)
def test_host_of_drops_the_port(header, host):
    assert host_of(header) == host


def test_no_network_means_no_lan_address(monkeypatch):
    class Unroutable:
        def __init__(self, *args):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def connect(self, address):
            raise OSError("Network is unreachable")

    monkeypatch.setattr(access.socket, "socket", Unroutable)

    assert access.primary_address() is None


def test_the_lan_address_is_the_one_the_mac_sends_from(monkeypatch):
    class Routed:
        def __init__(self, family, kind):
            assert (family, kind) == (socket.AF_INET, socket.SOCK_DGRAM)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def connect(self, address):
            pass

        def getsockname(self):
            return ("192.168.1.20", 54321)

    monkeypatch.setattr(access.socket, "socket", Routed)

    assert access.primary_address() == "192.168.1.20"


# --- The Host header ------------------------------------------------------------------


@pytest.mark.parametrize("host", ["127.0.0.1:8000", "localhost:8000", "[::1]:8000"])
def test_this_mac_by_its_loopback_names_is_always_accepted(client, host):
    assert client.get("/api/health", headers={"host": host}).status_code == 200


@pytest.mark.parametrize("host", ["evil.example", f"{MAC_LAN_ADDRESS}:8000", MAC_NAME])
def test_other_hosts_are_refused_while_lan_access_is_off(make_client, lan_mac, host):
    """A page that rebinds its own name to 127.0.0.1 still sends its own name."""
    client = make_client()

    response = client.get("/api/health", headers={"host": host})

    assert response.status_code == 400


@pytest.mark.parametrize(
    "host", [f"{MAC_LAN_ADDRESS}:8000", f"{MAC_NAME}:8000", "LOREIQ-TEST.LOCAL", "localhost"]
)
def test_with_lan_access_on_the_macs_network_names_are_accepted(make_client, lan_mac, host):
    client = make_client(**LAN)

    assert client.get("/api/health", headers={"host": host}).status_code == 200


def test_with_lan_access_on_other_hosts_are_still_refused(make_client, lan_mac):
    client = make_client(**LAN)

    assert client.get("/api/health", headers={"host": "evil.example"}).status_code == 400


# --- Who's asking ---------------------------------------------------------------------


def test_this_mac_needs_no_pairing(client):
    assert client.get("/api/access").json() == {"device": "mac", "lan": False}
    assert client.get("/api/campaigns").status_code == 200


def test_the_mac_by_its_own_network_address_is_the_mac(make_client, lan_mac):
    mac = make_client(address=(MAC_LAN_ADDRESS, 50000), **LAN)

    assert mac.get("/api/access").json() == {"device": "mac", "lan": True}
    assert mac.get("/api/lan").status_code == 200


def test_an_unpaired_device_is_told_how_to_pair_and_nothing_more(make_device):
    device = make_device(paired=False)

    assert device.get("/api/access").json() == {"device": "unpaired", "lan": True}
    assert device.get("/api/health").status_code == 200
    response = device.get("/api/campaigns")
    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "not_paired"
    assert "scan the QR code" in response.json()["detail"]["message"]
    # The app's page itself holds no data: it loads, and shows the pairing screen.
    assert device.get("/campaigns").status_code != 401


def test_a_wrong_cookie_is_not_paired(make_device):
    device = make_device(paired=False)
    device.cookies.set(COOKIE, "guess")

    assert device.get("/api/campaigns").status_code == 401


def test_the_qr_link_pairs_the_device_and_opens_the_app(make_device):
    device = make_device(paired=False)
    token = device.app.state.access.token()

    response = device.get(f"/pair?token={token}", follow_redirects=False)

    assert response.status_code == 303
    assert response.headers["location"] == "/"
    cookie = response.headers["set-cookie"]
    assert f"{COOKIE}={token}" in cookie
    assert "HttpOnly" in cookie
    assert "SameSite=strict" in cookie
    assert f"Max-Age={COOKIE_MAX_AGE}" in cookie
    assert device.get("/api/campaigns").status_code == 200
    assert device.get("/api/access").json()["device"] == "paired"


def test_a_stale_qr_link_opens_the_pairing_screen_without_pairing(make_device):
    device = make_device(paired=False)

    response = device.get("/pair?token=old", follow_redirects=False)

    assert response.status_code == 303
    assert response.headers["location"] == "/?pairing=expired"
    assert "set-cookie" not in response.headers
    assert device.get("/api/campaigns").status_code == 401


def test_opening_the_app_renews_a_paired_devices_cookie(make_device):
    device = make_device()

    response = device.get("/api/access")

    assert response.json()["device"] == "paired"
    assert f"Max-Age={COOKIE_MAX_AGE}" in response.headers["set-cookie"]


def test_the_token_survives_a_restart(make_client, make_device):
    device = make_device()
    token = device.app.state.access.token()

    again = make_client(**LAN)

    assert again.app.state.access.token() == token


# --- What a paired device may do (D72) ------------------------------------------------


def test_a_paired_device_uses_campaigns_lore_and_live(make_client, make_device):
    cid = campaign(make_client())
    device = make_device()

    assert device.get(f"/api/campaigns/{cid}").status_code == 200
    lore = {"name": "Borin", "type": "npc"}
    assert device.post(f"/api/campaigns/{cid}/lore", json=lore).status_code == 201
    assert device.get("/api/model-settings").status_code == 200
    assert device.post("/api/model-settings/live/warm").status_code == 204


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("PUT", "/api/model-settings/live", {"keep_alive": "1h"}),
        ("GET", "/api/lan", None),
        ("POST", "/api/lan/unpair", None),
    ],
)
def test_admin_stays_with_the_mac(make_device, method, path, body):
    device = make_device()

    response = device.request(method, path, json=body)

    assert response.status_code == 403
    assert response.json()["detail"] == {
        "code": "mac_only",
        "message": "Only the Mac running LoreIQ can do this.",
    }


def test_a_paired_device_cant_delete_a_campaign(make_client, make_device):
    mac = make_client()
    cid = campaign(mac)

    response = make_device().delete(f"/api/campaigns/{cid}")

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "mac_only"
    assert mac.get(f"/api/campaigns/{cid}").status_code == 200


# --- The phone address and QR code ----------------------------------------------------


def test_with_lan_access_off_there_is_no_phone_address(client):
    assert client.get("/api/lan").json() == {
        "enabled": False,
        "port": 8000,
        "address_url": None,
        "name_url": None,
        "address_qr_svg": None,
        "name_qr_svg": None,
    }


def test_the_qr_codes_pair_a_phone_at_the_macs_address_and_at_its_name(make_client, lan_mac):
    mac = make_client(**LAN)
    token = mac.app.state.access.token()

    info = mac.get("/api/lan").json()

    assert info["enabled"] is True
    assert info["address_url"] == f"http://{MAC_LAN_ADDRESS}:8000"
    assert info["name_url"] == f"http://{MAC_NAME}:8000"
    assert info["address_qr_svg"] == qr_svg(f"http://{MAC_LAN_ADDRESS}:8000/pair?token={token}")
    # Its own code: a browser keeps the pairing cookie per address.
    assert info["name_qr_svg"] == qr_svg(f"http://{MAC_NAME}:8000/pair?token={token}")


def test_no_network_address_leaves_only_the_name_qr_code(make_client, lan_mac, monkeypatch):
    monkeypatch.setattr(access, "primary_address", lambda: None)
    mac = make_client(**LAN)

    info = mac.get("/api/lan").json()

    assert info["address_url"] is None
    assert info["address_qr_svg"] is None
    assert info["name_qr_svg"] == qr_svg(
        f"http://{MAC_NAME}:8000/pair?token={mac.app.state.access.token()}"
    )
    assert info["name_url"] == f"http://{MAC_NAME}:8000"


def test_unpair_all_cuts_off_every_paired_device(make_client, make_device):
    device = make_device()
    mac = make_client(**LAN)
    old = mac.get("/api/lan").json()

    info = mac.post("/api/lan/unpair").json()

    assert info["address_qr_svg"] != old["address_qr_svg"]
    assert info["name_qr_svg"] != old["name_qr_svg"]
    # Each client is its own app over the same database: a restart reads the new token.
    again = make_device(paired=False)
    again.cookies.set(COOKIE, device.cookies[COOKIE])
    assert again.get("/api/campaigns").status_code == 401


def test_qr_svg_is_a_black_on_white_svg_document():
    svg = qr_svg("http://192.0.2.10:8000/pair?token=abc")

    assert svg.startswith("<svg")
    assert not svg.startswith("<?xml")
    assert 'fill="#fff"' in svg
    assert svg == qr_svg("http://192.0.2.10:8000/pair?token=abc")
    assert svg != qr_svg("http://192.0.2.10:8000/pair?token=abd")


def test_a_remote_device_is_never_the_mac(make_device):
    """REMOTE_ADDRESS stands for a phone; the fixture makes sure it isn't this Mac."""
    device = make_device()

    assert device.app.state.access.is_mac(REMOTE_ADDRESS[0]) is False


# --- Requests another site starts (CSRF) ----------------------------------------------


def test_another_site_cant_make_the_macs_browser_unpair_every_phone(make_client, make_device):
    """A page on any other site can submit a plain HTML form to 127.0.0.1: it
    comes from this Mac's own address, so the Origin header is what gives it away."""
    device = make_device()
    mac = make_client(**LAN)
    token = mac.app.state.access.token()

    response = mac.post("/api/lan/unpair", headers={"origin": "https://evil.example"})

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "cross_origin"
    assert mac.app.state.access.token() == token
    assert device.get("/api/campaigns").status_code == 200


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/campaigns"),
        ("DELETE", "/api/campaigns/1"),
        ("PUT", "/api/model-settings/live"),
    ],
)
def test_no_change_is_accepted_from_another_sites_page(client, method, path):
    response = client.request(method, path, json={}, headers={"origin": "http://evil.example"})

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "cross_origin"


def test_a_sandboxed_page_with_a_null_origin_is_refused(client):
    response = client.post("/api/campaigns", json={"name": "x"}, headers={"origin": "null"})

    assert response.status_code == 403


@pytest.mark.parametrize("origin", ["http://127.0.0.1:8000", "http://localhost:5173"])
def test_loreiqs_own_pages_may_make_changes(client, origin):
    response = client.post("/api/campaigns", json={"name": "Vellmark"}, headers={"origin": origin})

    assert response.status_code == 201


def test_a_paired_phone_on_the_lan_address_may_make_changes(make_client, make_device):
    cid = campaign(make_client())
    device = make_device()

    response = device.post(
        f"/api/campaigns/{cid}/lore",
        json={"name": "Borin", "type": "npc"},
        headers={"origin": f"http://{MAC_LAN_ADDRESS}:8000", "host": f"{MAC_LAN_ADDRESS}:8000"},
    )

    assert response.status_code == 201


def test_reading_is_allowed_from_anywhere_the_host_check_allows(client):
    """A cross-site GET can't read the answer (no CORS), and changes nothing."""
    response = client.get("/api/health", headers={"origin": "http://evil.example"})

    assert response.status_code == 200


def test_the_name_qr_code_pairs_the_phone_at_the_macs_name(make_device):
    device = make_device(paired=False)
    token = device.app.state.access.token()

    response = device.get(
        f"/pair?token={token}", headers={"host": f"{MAC_NAME}:8000"}, follow_redirects=False
    )

    assert response.status_code == 303
    assert f"{COOKIE}={token}" in response.headers["set-cookie"]
