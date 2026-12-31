// The Mac's code, its addresses and how the account is kept, without a network.

import Foundation
import Testing
@testable import HermesHQNative

/// One after the other: the tests with a stand-in Mac let this machine's own address count as a route, the others don't.
@Suite(.serialized, .enabled(if: HQOwnBots.on)) enum HQMacTests {}

/// The build made for testers without these Bots.
@Suite(.enabled(if: !HQOwnBots.on)) struct HQMacOffTests {
    @MainActor @Test func nothingOffersThemAndTheirCodeIsRefused() throws {
        #expect(!HQMacFlow.offered)
        let body = try JSONValue.object(["url": "wss://studio-mac.local:18931", "product": "hq"]).encoded()
        let code = body.base64EncodedString().replacingOccurrences(of: "=", with: "")
        #expect(HQMacCode.read(code) == .failure(.turnedOff))
        #expect(HQMacWords.say(.turnedOff) == "Update HQ to use Bots from your Mac.")
        #expect(throws: OpenClawSetupCodeError.hqMac) { try #require(OpenClawSetupCode.structuredResult(code)).get() }
        #expect(OpenClawSetupCodeError.hqMac.userMessage == "Update HQ to use Bots from your Mac.")
    }
}

extension HQMacTests { struct Code {
    init() { HQMacRoute.loopbackForTests.set(false) }

    private static let now = Date(timeIntervalSince1970: 1_800_000_000)
    private static let id = "3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f50"

    private func code(_ changes: [String: JSONValue?] = [:]) -> String {
        var body: [String: JSONValue] = [
            "url": "wss://studio-mac.local:18931", "host": "studio-mac.local", "port": 18931, "tls": true, "product": "hq",
            "macId": .string(Self.id), "macName": "Studio Mac",
            "routes": ["studio-mac.local:18931", "192.168.1.20:18931", "studio-mac.tail1234.ts.net:18931", "100.101.102.103:18931"],
            "tlsFingerprint": .string(String(repeating: "ab", count: 32)), "bootstrapToken": .string(String(repeating: "k", count: 43)),
            "expiresAtMs": .number((Self.now.timeIntervalSince1970 + 600) * 1000),
        ]
        for (key, value) in changes { body[key] = value }
        let data = (try? JSONValue.object(body).encoded()) ?? Data()
        return data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    @Test func readsTheCodeHQShows() throws {
        let read = try #require(HQMacCode.read(" \n" + code() + "\n")).get()
        #expect(read.macId == Self.id && read.macName == "Studio Mac" && read.routes.count == 4)
        #expect(read.routes.first == "studio-mac.local:18931")
        #expect(read.expiresAt == Self.now.addingTimeInterval(600))
        #expect(OpenClawCertificate.normalize(read.pin) == read.pin)
    }

    @Test func refusesWhatIsMissingOrUnsafe() {
        let bad: [(String, [String: JSONValue?])] = [
            ("no lock", ["tls": false]), ("no pin", ["tlsFingerprint": .some(nil)]), ("short pin", ["tlsFingerprint": "abcd"]),
            ("no Mac", ["macId": .some(nil)]), ("odd Mac", ["macId": "../otto"]), ("short key", ["bootstrapToken": "abc"]),
            ("plain address", ["url": "ws://studio-mac.local:18931"]), ("another host", ["host": "wren.local"]),
            ("another port", ["port": 1]), ("no addresses", ["routes": []]),
            ("one public address among good ones", ["routes": ["studio-mac.local:18931", "8.8.8.8:18931"]]),
            ("a public name", ["routes": ["studio-mac.local:18931", "example.com:18931"]]),
            ("this phone itself", ["routes": ["studio-mac.local:18931", "127.0.0.1:18931"]]),
            ("the address is not one of the list", ["routes": ["192.168.1.20:18931"]]), ("no end", ["expiresAtMs": .some(nil)]),
        ]
        for (name, change) in bad {
            #expect(HQMacCode.read(code(change)) == .failure(.unsafe), "\(name)")
        }
        #expect(HQMacCode.read("hello") == nil && HQMacCode.read("") == nil)
        #expect(HQMacCode.read(code(["product": "openclaw"])) == nil)
        #expect(HQMacCode.read(code(["product": .some(nil)])) == nil)
    }

    /// This device's clock can be wrong, so only the Mac says that a code is too old.
    @Test(arguments: [-3600.0, 0, 660, 3600]) func aCodeIsReadWhateverTheClockSays(_ age: Double) throws {
        let ends = JSONValue.number((Date().timeIntervalSince1970 + 600 - age) * 1000)
        _ = try #require(HQMacCode.read(code(["expiresAtMs": ends]))).get()
    }

    @Test func theOpenClawFormSendsItToItsOwnPlace() {
        #expect(throws: OpenClawSetupCodeError.hqMac) { try #require(OpenClawSetupCode.structuredResult(code())).get() }
        #expect(OpenClawSetupCodeError.hqMac.userMessage == HQMacWords.wrongPlace)
    }

    @Test func onlyPrivateAddressesAreRoutes() {
        for good in ["10.0.0.4:18931", "172.16.0.1:1", "172.31.9.9:65535", "192.168.1.20:18931", "169.254.3.4:18931", "100.64.0.1:18931",
                     "100.127.255.254:18931", "Studio-Mac.local:18931", "studio-mac.tail1234.ts.net:18931"] {
            #expect(HQMacRoute(good) != nil, "\(good)")
        }
        for bad in ["11.0.0.4:18931", "172.32.0.1:18931", "192.169.1.1:18931", "100.128.0.1:18931", "127.0.0.1:18931", "0.0.0.0:1",
                    "010.0.0.1:18931", "10.0.0.4", "10.0.0.4:0", "10.0.0.4:65536", "10.0.0.4:+80", "example.com:18931", ".local:18931",
                    "a@studio.local:18931", "studio.local/x:18931", "[fe80::1]:18931", "studio mac.local:18931"] {
            #expect(HQMacRoute(bad) == nil, "\(bad)")
        }
    }

    @Test func aTailscaleAddressWaitsForTailscale() {
        let saved = ["100.101.102.103:18931", "192.168.1.20:18931"]
        #expect(HQMacRoute.usable(saved, interfaces: [.init(name: "en0", address: "192.168.1.7")]).map(\.text) == ["192.168.1.20:18931"])
        #expect(HQMacRoute.usable(saved, interfaces: [.init(name: "utun3", address: "100.90.1.1")]).map(\.text) == saved)
    }

    @Test func namesAreOneCleanLine() {
        #expect(HQMacRoute.name("Studio\nMac\u{7}") == "StudioMac")
        #expect(HQMacRoute.name("  ") == "Mac" && HQMacRoute.name(nil) == "Mac")
        #expect(HQMacRoute.name(String(repeating: "a", count: 200)).count == 60)
    }

    // MARK: Saved

    private func account() throws -> StoredAccount {
        let read = try #require(HQMacCode.read(code())).get()
        let phone = try #require(HQPhoneInfo(["macId": .string(Self.id), "macName": "Studio Mac",
                                              "routes": ["studio-mac.local:18931", "192.168.1.20:18931"], "readOnly": false]))
        return StoredAccount(mac: read, phone: phone, route: "192.168.1.20:18931", token: "t-1",
                             credentials: OpenClawCredentials(mac: read, known: nil), known: nil)
    }

    @Test func anAccountKeepsItsMacAndNotTheCode() throws {
        let saved = try account()
        #expect(saved.username == "hq:" + Self.id && saved.isHQ && saved.isOpenClaw && saved.hasSession)
        #expect(saved.label == "Studio Mac")
        #expect(saved.openclaw?.routes == ["192.168.1.20:18931", "studio-mac.local:18931"])   // the one that answered first
        #expect(saved.openclaw?.bootstrapToken == nil && saved.openclaw?.deviceToken == "t-1")
        #expect(saved.gatewayAccount?.isHQ == true && saved.gatewayAccount?.isOpenClaw == true)
        #expect(saved.gatewayAccount.map(GatewayNaming.accountName) == GatewayNaming.macAccountName)
        let row = GatewayNaming.row(url: try #require(URL(string: saved.url)), label: saved.label, accountName: GatewayNaming.macAccountName, hasSession: true)
        #expect(row.title == "Studio Mac" && row.subtitle == GatewayNaming.macAccountName)   // never an address
    }

    @Test func pairingAgainKeepsThePlaceTheKeyAndAChosenName() throws {
        var before = try account()
        before.label = "Desk"
        let other = try #require(HQMacCode.read(code(["url": "wss://192.168.1.44:18931", "host": "192.168.1.44",
                                                      "routes": ["192.168.1.44:18931"]]))).get()
        let credentials = OpenClawCredentials(mac: other, known: before.openclaw)
        #expect(credentials.devicePrivateKey == before.openclaw?.devicePrivateKey)
        let phone = try #require(HQPhoneInfo(["macId": .string(Self.id), "macName": "Studio Mac", "routes": ["192.168.1.44:18931"]]))
        let after = StoredAccount(mac: other, phone: phone, route: "192.168.1.44:18931", token: "t-2", credentials: credentials, known: before)
        #expect(after.key == before.key && after.label == "Desk" && after.openclaw?.routes == ["192.168.1.44:18931"])
    }

    /// The parts of the list an HQ from before this knew, as it would write them back.
    private struct OldCredentials: Codable { var token, bootstrapToken, password, deviceToken: String?; var devicePrivateKey: Data; var clientId: String; var tlsFingerprint: String? }
    private struct OldAccount: Codable { var url, username: String; var label, engine: String?; var openclaw: OldCredentials? }
    private struct OldList: Codable { var current: String?; var accounts: [OldAccount] }

    @Test func oldListsReadAsBeforeAndAnOldHQCanReadTheNewOne() throws {
        var claw = OpenClawCredentials(deviceToken: "t-9", devicePrivateKey: Data(repeating: 1, count: 32), clientId: "openclaw-ios")
        claw.tlsFingerprint = OpenClawCertificate.normalize(String(repeating: "cd", count: 32))
        let plain = StoredAccount(url: "https://wren.example.com", username: "openclaw", engine: .openclaw, openclaw: claw)
        let json = String(decoding: try JSONEncoder().encode(plain), as: UTF8.self)
        for word in ["product", "macId", "macName", "routes"] { #expect(!json.contains("\"\(word)\""), "\(word)") }

        let mac = try account()
        let list = SavedAccounts(current: mac.key, accounts: [mac, plain])
        let old = try JSONDecoder().decode(OldList.self, from: JSONEncoder().encode(list))
        #expect(old.accounts.map(\.username) == [mac.username, "openclaw"])

        // The old HQ saved it again without the new parts: still this Mac, at the address it was paired at.
        let again = try #require(try SavedAccounts.decode(JSONEncoder().encode(old)))
        let healed = try #require(again.accounts.first)
        #expect(healed.openclaw?.isHQ == true && healed.openclaw?.macId == Self.id && healed.openclaw?.tlsFingerprint == mac.openclaw?.tlsFingerprint)
        #expect(StoredAccount.pairedRoute(healed.url) == ["studio-mac.local:18931"])
        #expect(again.accounts.last?.openclaw?.isHQ == false)
    }

    @Test func sharingNeverSeesAMac() throws {
        let mac = try account()
        let data = try JSONEncoder().encode(SavedAccounts(current: mac.key, accounts: [mac]))
        #expect(ShareAccounts.current(in: data) == nil)
    }

    @Test @MainActor func pagesOfOtherProductsAreGone() throws {
        let mac = try #require(try account().gatewayAccount)
        for id in ["openclaw-workboard", "openclaw-live", "openclaw-plugins", "openclaw-mcp", "messaging", "files", "usage", "command-center",
                   "marketplace", "kanban", "pinned", "profiles", "import-sessions"] {
            #expect(!HQMacPages.keeps(row: id, for: mac), "\(id)")
        }
        #expect(HQMacPages.keeps(row: "jobs", for: mac) && HQMacPages.keeps(row: PagesTabs.settingsRowID, for: mac))
        #expect(!HQMacPages.keeps(setting: "openclaw:config", for: mac))
        let claw = try #require(StoredAccount(url: "https://wren.example.com", username: "openclaw", engine: .openclaw).gatewayAccount)
        #expect(!claw.isHQ && HQMacPages.keeps(row: "openclaw-workboard", for: claw) && HQMacPages.keeps(setting: "openclaw:config", for: claw))
    }

    @Test @MainActor func aSilentMacIsCalledByItsName() throws {
        let mac = try account()
        let away = HQMacAway.words(.timeout, for: mac)
        #expect(away.title == "Can’t reach Studio Mac")
        #expect(HQMacAway.words(.gatewayError(HQMacWords.updateHQ), for: mac).title == HQMacWords.updateHQ)
        #expect(HQMacAway.sentence("Can’t reach Studio Mac", "It may be asleep, or HQ is closed.") == "Can’t reach Studio Mac. It may be asleep, or HQ is closed.")
        #expect(HQMacAway.sentence("无法连接到 Studio Mac", "Mac 可能已睡眠，或 HQ 已关闭。") == "无法连接到 Studio Mac。Mac 可能已睡眠，或 HQ 已关闭。")
        #expect(HQMacAway.sentence("Update HQ on this iPhone.", "") == "Update HQ on this iPhone.")
        let wifi = [GatewayAddress.Interface(name: "en0", address: "192.168.1.7")]
        #expect(HQMacWords.say(HQMacDialError(failure: .timeout), hasTailscaleRoute: true, interfaces: wifi) == "It may be asleep, or HQ is closed.")
        let mobile = [GatewayAddress.Interface(name: "pdp_ip0", address: "10.4.4.4")]
        #expect(HQMacWords.say(HQMacDialError(failure: .timeout), hasTailscaleRoute: false, interfaces: mobile) == HQMacWords.sameWiFi)
        #expect(HQMacWords.say(HQMacDialError(failure: .timeout), hasTailscaleRoute: true, interfaces: mobile) == HQMacWords.tailscaleOff)
    }

    @Test func refusalsAreReadFromTheirCodes() {
        func read(_ code: String, _ more: [String: JSONValue] = [:]) -> HQMacRefusal {
            var details = more; details["code"] = .string(code)
            return HQMacRefusal(OpenClawErrorPayload(code: "UNAUTHORIZED", message: "no", details: .object(details)))
        }
        #expect(read("PAIRING_REQUIRED", ["number": "012345"]) == .waiting(number: "012345"))
        #expect(read("PAIRING_REQUIRED", ["number": "<b>1"]) == .waiting(number: nil))
        #expect(read("HQ_PAIRING_REFUSED") == .refused && read("AUTH_BOOTSTRAP_TOKEN_INVALID") == .codeUsed)
        #expect(read("HQ_UPDATE_REQUIRED") == .updateHQ && read("HQ_PHONE_REMOVED") == .removed)
        #expect(read("AUTH_RATE_LIMITED", ["retryAfterMs": 5000]) == .rateLimited(seconds: 5))
        #expect(read("AUTH_RATE_LIMITED", ["retryAfterMs": 1e12]) == .rateLimited(seconds: 600))
    }
} }
