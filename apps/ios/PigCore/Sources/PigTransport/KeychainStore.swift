import Foundation
import PigCrypto
import PigProtocol
import Security

/// Persists client static X25519 private keys in iOS/macOS Keychain and paired host metadata in UserDefaults.
public final class KeychainHostStore: @unchecked Sendable {
    private let service: String
    private let hostsKey = "pig.remote.paired_hosts.v1"
    private let activeHostKey = "pig.remote.active_host_id.v1"
    private let defaults: UserDefaults

    public init(service: String = "dev.pig.ios.remote", defaults: UserDefaults = .standard) {
        self.service = service
        self.defaults = defaults
    }

    public func listHosts() -> [PairedHostProfile] {
        guard let data = defaults.data(forKey: hostsKey) else { return [] }
        return (try? JSONDecoder().decode([PairedHostProfile].self, from: data)) ?? []
    }

    public func saveHost(_ profile: PairedHostProfile, clientPrivateKey: String? = nil) throws {
        if let key = clientPrivateKey {
            try storePrivateKey(key, forHostId: profile.hostId)
        }
        var hosts = listHosts()
        if let idx = hosts.firstIndex(where: { $0.hostId == profile.hostId }) {
            hosts[idx] = profile
        } else {
            hosts.insert(profile, at: 0)
        }
        let encoded = try JSONEncoder().encode(hosts)
        defaults.set(encoded, forKey: hostsKey)
        defaults.set(profile.hostId, forKey: activeHostKey)
    }

    public func removeHost(hostId: String) {
        deletePrivateKey(forHostId: hostId)
        let next = listHosts().filter { $0.hostId != hostId }
        if let encoded = try? JSONEncoder().encode(next) {
            defaults.set(encoded, forKey: hostsKey)
        }
        if defaults.string(forKey: activeHostKey) == hostId {
            defaults.set(next.first?.hostId, forKey: activeHostKey)
        }
    }

    public func activeHostId() -> String? {
        defaults.string(forKey: activeHostKey) ?? listHosts().first?.hostId
    }

    public func setActiveHostId(_ hostId: String?) {
        defaults.set(hostId, forKey: activeHostKey)
    }

    public func loadPrivateKey(forHostId hostId: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "client-key:\(hostId)",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func storePrivateKey(_ key: String, forHostId hostId: String) throws {
        deletePrivateKey(forHostId: hostId)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "client-key:\(hostId)",
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(key.utf8)
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
    }

    private func deletePrivateKey(forHostId hostId: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "client-key:\(hostId)"
        ]
        SecItemDelete(query as CFDictionary)
    }
}
