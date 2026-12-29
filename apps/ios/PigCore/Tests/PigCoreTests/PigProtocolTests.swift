import Foundation
import PigProtocol
import PigStore
import PigTransport
import Testing

struct PigProtocolTests {
    @Test func decodesValidPairingUriAndRejectsMalformed() throws {
        let payload = RemotePairingPayload(
            hostId: "host-1",
            hostName: "Studio Mac",
            hostPubKey: Base64URL.encode(Data(repeating: 3, count: 32)),
            endpoints: ["ws://192.168.1.5:19421/v1/ws"],
            relay: "wss://relay.pig.dev",
            pairId: "pair-1",
            pairSecret: Base64URL.encode(Data(repeating: 5, count: 32)),
            expiresAt: 1_900_000_000_000
        )
        let encoded = Base64URL.encode(try JSONEncoder().encode(payload))
        let decoded = RemotePairingPayload.decode(uri: "pig://pair?d=\(encoded)")
        #expect(decoded == payload)
        #expect(RemotePairingPayload.decode(uri: "https://example.com/?d=\(encoded)") == nil)
        #expect(RemotePairingPayload.decode(uri: "pig://pair?d=broken") == nil)
    }

    @Test func parsesMarkdownBlocksCleanlyIncludingUnclosedStreamingFence() {
        let md = """
        # Summary

        Fixed hover jitter in `ProjectSpaceSwitcher`.

        - Removed layout width transitions
        - Added shared tooltip overlay

        ```swift
        let ok = true
        ```

        > Verified on iOS 17+
        """
        let blocks = MarkdownBlockParser.parse(md)
        #expect(blocks == [
            .heading(level: 1, text: "Summary"),
            .paragraph("Fixed hover jitter in `ProjectSpaceSwitcher`."),
            .bulletList(["Removed layout width transitions", "Added shared tooltip overlay"]),
            .codeBlock(language: "swift", code: "let ok = true"),
            .blockquote("Verified on iOS 17+")
        ])

        let streaming = "Working on patch:\n```ts\nconst x = 1"
        let streamBlocks = MarkdownBlockParser.parse(streaming)
        #expect(streamBlocks == [
            .paragraph("Working on patch:"),
            .codeBlock(language: "ts", code: "const x = 1")
        ])
    }

    @Test @MainActor func demoModeSupportsApprovalsTasksAndSending() async {
        let suiteName = "pig.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = BotStore(hostStore: KeychainHostStore(service: suiteName, defaults: defaults))
        store.enterDemoMode()

        #expect(store.phase == .demo)
        #expect(store.timeline.count == 4)
        #expect(store.approvals.count == 1)
        #expect(store.activeTasks.count == 1)

        let approval = store.approvals[0]
        await store.replyApproval(approval, choice: "allow_once")
        #expect(store.approvals.isEmpty)
        #expect(store.activeTasks.isEmpty)
        #expect(store.timeline.count == 5)
    }
}
