import Foundation

/// Single source of truth for the server port: env, then UserDefaults "copilotPort", then 17890,
/// resolved once at launch and passed to the child server so both agree.
enum ServerConfig {
    static let port: Int = {
        if let env = ProcessInfo.processInfo.environment["COPILOT_PORT"],
           let value = Int(env), (1...65535).contains(value) {
            return value
        }
        let stored = UserDefaults.standard.integer(forKey: "copilotPort")
        if (1...65535).contains(stored) {
            return stored
        }
        return 17890
    }()

    static var baseURL: URL {
        URL(string: "http://localhost:\(port)")!
    }

    static var wsURL: URL {
        URL(string: "ws://localhost:\(port)")!
    }

    /// Convenience for REST endpoints: `ServerConfig.url("/health")`.
    static func url(_ pathAndQuery: String) -> URL {
        URL(string: "http://localhost:\(port)\(pathAndQuery)")!
    }
}
