import Foundation
import Network
import PigProtocol

public struct DiscoveredLanHost: Sendable, Equatable, Identifiable {
    public var id: String { "\(name)::\(hostId ?? "")" }
    public let name: String
    public let hostId: String?

    public init(name: String, hostId: String?) {
        self.name = name
        self.hostId = hostId
    }
}

/// Discovers Pig Desktop hosts advertising `_pig-remote._tcp` on the local Wi-Fi network.
@MainActor
public final class BonjourHostBrowser {
    private var browser: NWBrowser?
    private let onUpdate: @Sendable ([DiscoveredLanHost]) -> Void

    public init(onUpdate: @escaping @Sendable ([DiscoveredLanHost]) -> Void) {
        self.onUpdate = onUpdate
    }

    public func start() {
        stop()
        let params = NWParameters()
        params.includePeerToPeer = true
        let descriptor = NWBrowser.Descriptor.bonjourWithTXTRecord(
            type: RemoteProtocolConstants.bonjourServiceType,
            domain: "local."
        )
        let browser = NWBrowser(for: descriptor, using: params)
        let callback = onUpdate
        browser.browseResultsChangedHandler = { results, _ in
            let hosts: [DiscoveredLanHost] = results.compactMap { result in
                guard case let .service(name, _, _, _) = result.endpoint else { return nil }
                var hostId: String?
                if case let .bonjour(record) = result.metadata {
                    hostId = record["hostId"]
                }
                return DiscoveredLanHost(name: name, hostId: hostId)
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            callback(hosts)
        }
        browser.start(queue: .global(qos: .utility))
        self.browser = browser
    }

    public func stop() {
        browser?.cancel()
        browser = nil
    }
}
