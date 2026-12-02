import Foundation

/// The background behind the app's screens. Black and Dark grey keep the app
/// dark and Light grey keeps it light, whatever the iPhone's own appearance is.
/// A stored name this build no longer has falls back to Dark grey.
public enum ChatBackdrop: String, CaseIterable, Sendable {
    case black
    case ink
    case grey

    public static let fallback = ChatBackdrop.ink

    public var isLight: Bool { self == .grey }

    public var red: Double {
        switch self {
        case .black: 0
        case .ink: 14 / 255
        case .grey: 242 / 255
        }
    }

    public var green: Double {
        switch self {
        case .black: 0
        case .ink: 14 / 255
        case .grey: 242 / 255
        }
    }

    public var blue: Double {
        switch self {
        case .black: 0
        case .ink: 16 / 255
        case .grey: 247 / 255
        }
    }

    public var title: String {
        switch self {
        case .black: "Black"
        case .ink: "Dark grey"
        case .grey: "Light grey"
        }
    }
}
