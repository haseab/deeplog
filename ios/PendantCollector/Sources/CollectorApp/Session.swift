import Foundation
import Security
import CryptoKit
import SwiftUI

struct NativeTokens: Codable {
    let accessToken: String
    let refreshToken: String
    let expiresAt: Double
}
enum NetworkError: Error { case invalidConfiguration, invalidResponse, signInRequired }

enum SecureStore {
    static func read(_ key: String) -> Data? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "PendantCollector",
            kSecAttrAccount as String: key, kSecReturnData as String: true]
        var data: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &data) == errSecSuccess else { return nil }
        return data as? Data
    }
    static func write(_ bytes: Data, key: String) throws {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "PendantCollector", kSecAttrAccount as String: key]
        let attributes:[String:Any] = [
            kSecValueData as String:bytes,
            kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updated=SecItemUpdate(q as CFDictionary,attributes as CFDictionary)
        if updated==errSecSuccess{return}
        guard updated==errSecItemNotFound else{throw NetworkError.invalidConfiguration}
        var value=q
        for (key,entry) in attributes {value[key]=entry}
        guard SecItemAdd(value as CFDictionary,nil)==errSecSuccess else{throw NetworkError.invalidConfiguration}
    }
}
private func configuredServer() -> String {
    if let saved = UserDefaults.standard.string(forKey: "collector.server"), !saved.isEmpty { return saved }
    if let value = Bundle.main.object(forInfoDictionaryKey: "CollectorServerURL") as? String,
       let u = URL(string: value), u.scheme == "https", u.host != nil { return value }
    return ""
}
@MainActor final class CollectorSession: ObservableObject {
    @Published var server = configuredServer()
    @Published var email = UserDefaults.standard.string(forKey: "collector.email") ?? ""
    @Published var signedIn = false
    @Published var message = ""
    private var tokens: NativeTokens?
    private var refreshing: Task<NativeTokens, Error>?
    private let network: URLSession = {
        let c = URLSessionConfiguration.default
        c.allowsCellularAccess = true
        c.allowsExpensiveNetworkAccess = true
        c.timeoutIntervalForRequest = 20
        c.timeoutIntervalForResource = 30
        return URLSession(configuration: c)
    }()
    private var rejectedStoredSession=false
    init() {restoreStoredSession()}
    func restoreStoredSession() {
        guard tokens==nil,!rejectedStoredSession,
              let bytes=SecureStore.read("session"),
              let value=try? JSONDecoder().decode(NativeTokens.self,from:bytes) else{return}
        tokens=value;signedIn=true
    }
    func base() throws -> URL {
        guard let url = URL(string: server), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path == "" || url.path == "/" else { throw NetworkError.invalidConfiguration }
        return url
    }
    func call(_ path: String, body: [String: Any]) async throws -> Data {
        var request = URLRequest(url: try base().appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await network.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw NetworkError.invalidResponse }
        if http.statusCode == 401 || http.statusCode == 403 { throw NetworkError.signInRequired }
        guard (200..<300).contains(http.statusCode) else { throw NetworkError.invalidResponse }
        return data
    }
    func signIn() async {
        do {
            _ = try base()
            var bytes = [UInt8](repeating: 0, count: 48)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw NetworkError.invalidConfiguration }
            func url64(_ d: Data) -> String {
                d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
            }
            let verifier = url64(Data(bytes)), challenge = url64(Data(SHA256.hash(data: Data(verifier.utf8))))
            try SecureStore.write(Data(verifier.utf8), key: "pkce")
            _ = try await call("api/collector/login", body: ["email": email, "challenge": challenge])
            UserDefaults.standard.set(server, forKey: "collector.server")
            UserDefaults.standard.set(email, forKey: "collector.email")
            message = "Open the sign-in email on this iPhone."
        } catch { message = "Could not request a link. Check the server address and email delivery settings." }
    }
    func receive(_ url: URL) async {
        guard url.scheme == "deeplog-pendant", url.host == "auth",
              let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value,
              let saved = SecureStore.read("pkce"), let verifier = String(data: saved, encoding: .utf8) else {
            message = "This sign-in link could not be used."; return
        }
        do {
            let data = try await call("api/collector/token", body: ["code": code, "verifier": verifier])
            let value = try JSONDecoder().decode(NativeTokens.self, from: data)
            try SecureStore.write(data, key: "session")
            tokens = value; rejectedStoredSession=false; signedIn = true; message = "Signed in."
        } catch { message = "Sign-in failed. Request a new link on this iPhone." }
    }
    func refreshAccessToken() async throws {
        guard let value = tokens else { throw NetworkError.signInRequired }
        if let refreshing { tokens = try await refreshing.value; return }
        let task = Task { @MainActor in
            let data = try await self.call("api/collector/token", body: ["refreshToken": value.refreshToken])
            let next = try JSONDecoder().decode(NativeTokens.self, from: data)
            try SecureStore.write(data, key: "session")
            return next
        }
        refreshing = task
        defer { refreshing = nil }
        do { tokens = try await task.value }
        catch NetworkError.signInRequired { tokens = nil; rejectedStoredSession=true; signedIn = false; message = "Please sign in again."; throw NetworkError.signInRequired }
    }
    func accessToken() async throws -> String {
        guard let value = tokens else { throw NetworkError.signInRequired }
        if value.expiresAt < Date().timeIntervalSince1970 + 60 { try await refreshAccessToken() }
        guard let current = tokens else { throw NetworkError.signInRequired }
        return current.accessToken
    }
    func get(_ path: String, params: [URLQueryItem] = []) async throws -> Data {
        var u = URLComponents(url: try base(), resolvingAgainstBaseURL: false)!
        u.percentEncodedPath = "/" + path
        u.queryItems = params.isEmpty ? nil : params
        var request = URLRequest(url: u.url!)
        request.setValue("Bearer " + (try await accessToken()), forHTTPHeaderField: "Authorization")
        var (data, response) = try await network.data(for: request)
        if (response as? HTTPURLResponse)?.statusCode == 401 {
            try await refreshAccessToken()
            request.setValue("Bearer " + (try await accessToken()), forHTTPHeaderField: "Authorization")
            (data, response) = try await network.data(for: request)
        }
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw NetworkError.invalidResponse }
        return data
    }
    func post(_ path:String,body:[String:Any])async throws->Data {
        var request=URLRequest(url:try base().appendingPathComponent(path));request.httpMethod="POST"
        request.setValue("application/json",forHTTPHeaderField:"Content-Type")
        request.setValue("Bearer "+(try await accessToken()),forHTTPHeaderField:"Authorization")
        request.httpBody=try JSONSerialization.data(withJSONObject:body)
        let(data,response)=try await network.data(for:request)
        guard (response as? HTTPURLResponse)?.statusCode==200 else{throw NetworkError.invalidResponse}
        return data
    }
    func checkpoint(pendant: String, stream: String) async throws -> [String: Any] {
        let data = try await get("api/archive/checkpoint", params: [
            URLQueryItem(name: "pendant", value: pendant), URLQueryItem(name: "stream", value: stream)])
        guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw NetworkError.invalidResponse }
        return result
    }
    func recordAck(pendant: String, stream: String, through: UInt64) async throws {
        var request = URLRequest(url: try base().appendingPathComponent("api/archive/checkpoint"))
        request.httpMethod = "POST"
        request.setValue("Bearer " + (try await accessToken()), forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["pendant": pendant, "stream": stream, "through": through])
        let (_, response) = try await network.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw NetworkError.invalidResponse }
    }
}
