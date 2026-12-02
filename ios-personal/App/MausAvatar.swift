// The bot's face — the same body and the same face placement the desktop draws.
//
// The body is whichever one the bot wears: `MausBodies` in `CompanionCore` is
// the phone's half of the generated catalog that also bakes
// `shared/mascot-bodies.ts`, so the two renderers cannot drift the way
// desktop's 0.74 face scale and the phone's 0.84 already did once. Parsing and
// placing a body is `CompanionCore.MausSilhouette`; this file is the drawing.
//
// The phone draws only the idle expression, still: it does not port the
// desktop's moods or motion, so every bot looks the same on every screen.
import CompanionCore
import SwiftUI

enum MausPalette {
    /// src/lib/mascot.ts — MAUS_COLORS
    private static let hex: [String: String] = [
        "green": "#009957",
        "blue": "#377FE6",
        "red": "#D94B52",
        "orange": "#E78531",
        "purple": "#8057C8",
        "cyan": "#0EA5C6",
        "pink": "#D84F8B",
        "yellow": "#D8A729",
        "teal": "#01A492",
        "coral": "#E5634E",
    ]

    static func color(_ name: String) -> Color {
        Color(hex: hex[name] ?? "#8E8E93")
    }

}

/// The viewport half of the silhouette: how the face box lands in a rect.
///
/// The body itself — the path data, the parser and the per-body cache — moved
/// to `CompanionCore.MausSilhouette`, where `swift test` can reach it. What
/// stays here is what depends on `MausFaceData`, which is app-side artwork.
extension MausSilhouette {
    /// The face box with the desktop's 15-unit margin around it (its viewBox
    /// is `-15 -15 258.541 258.541`), so a face is the desktop's size.
    static let margin: CGFloat = 15

    /// The transform that puts the margined face box into `rect`.
    static func fit(_ rect: CGRect) -> CGAffineTransform {
        let side = MausFaceData.faceBox + margin * 2
        let k = min(rect.width, rect.height) / side
        return CGAffineTransform(translationX: margin, y: margin)
            .concatenating(CGAffineTransform(scaleX: k, y: k))
            .concatenating(CGAffineTransform(
                translationX: rect.minX + (rect.width - side * k) / 2,
                y: rect.minY + (rect.height - side * k) / 2
            ))
    }
}

/// A bot's face: its body in its colours, wearing the idle expression.
struct MausAvatar: View {
    let color: String
    var size: CGFloat = 52
    /// Which body from the catalog to draw. Anything unrecognised — an older
    /// bot with no choice recorded, a newer desktop's body this build has not
    /// shipped yet — falls back to the shipped `cursor`.
    var bodyId: String? = MausSilhouette.defaultBody
    var faceColor: MascotFaceColor? = nil

    var body: some View {
        Canvas { context, canvasSize in
            MausFace.draw(in: &context, size: canvasSize, color: color, faceColor: faceColor, bodyId: bodyId)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

enum MausFace {
    private static let expression = MausFaceData.pools[.idle]?.first ?? 0
    /// The desktop's `lookAround` default: how much of an expression's own
    /// look-direction to keep.
    private static let lookAround: CGFloat = 0.35

    static func draw(in context: inout GraphicsContext, size: CGSize, color: String, faceColor: MascotFaceColor?, bodyId: String?) {
        context.concatenate(MausSilhouette.fit(CGRect(origin: .zero, size: size)))
        // Wrapping the cached `CGPath` is a retain, not a re-parse: the body
        // is parsed and placed once per id, inside `CompanionCore`.
        let body = Path(MausSilhouette.inFaceBox(bodyId))
        let a = MausSilhouette.anchor(bodyId)

        let bounds = MausSilhouette.faceBoxBounds(bodyId)
        context.fill(body, with: .linearGradient(
            Gradient(stops: MausPalette.gradientStops(color)),
            startPoint: CGPoint(x: bounds.maxX, y: bounds.minY),
            endPoint: CGPoint(x: bounds.minX, y: bounds.maxY)
        ))

        // The face is painted on the body: clipped to it, anchored in it.
        context.clip(to: body)
        context.translateBy(x: a.x, y: a.y)
        context.scaleBy(x: a.scale, y: a.scale)
        context.translateBy(x: -MausFaceData.faceCentre.x, y: -MausFaceData.faceCentre.y)

        let ink: Color = faceColor == .black ? .black : .white
        let gaze = MausFaceData.gaze(expression)
        let rings = [0, 1].map { eye in
            MausFaceData.ring(expression, eye: eye).map { CGPoint(x: $0.x + gaze.x * lookAround, y: $0.y + gaze.y * lookAround) }
        }
        for ring in rings {
            var path = Path()
            path.addLines(ring)
            path.closeSubpath()
            context.fill(path, with: .color(ink))
        }

        let mouth = MausFaceData.mouth(expression)
        context.stroke(
            mouthPath(mouthFrame(rings, mouth), mouth),
            with: .color(ink),
            style: StrokeStyle(lineWidth: MausFaceData.mouthStroke, lineCap: .round)
        )
    }

    private static func centre(_ ring: [CGPoint]) -> CGPoint {
        var x: CGFloat = 0, y: CGFloat = 0
        for p in ring { x += p.x; y += p.y }
        return CGPoint(x: x / CGFloat(ring.count), y: y / CGFloat(ring.count))
    }

    /// The mouth hangs off the eyes: centred under the pair, tilted with
    /// them, pushed clear of whichever eye is tallest.
    private static func mouthFrame(_ rings: [[CGPoint]], _ spec: [CGFloat]) -> (x: CGFloat, y: CGFloat, angle: CGFloat) {
        let c0 = centre(rings[0]), c1 = centre(rings[1])
        let theta = atan2(c1.y - c0.y, c1.x - c0.x)
        var halfHeight: CGFloat = 0
        for ring in rings {
            var lo = CGFloat.infinity, hi = -CGFloat.infinity
            for p in ring { lo = min(lo, p.y); hi = max(hi, p.y) }
            halfHeight = max(halfHeight, (hi - lo) / 2)
        }
        let drop = halfHeight + spec[2]
        return (
            x: (c0.x + c1.x) / 2 - sin(theta) * drop,
            y: (c0.y + c1.y) / 2 + cos(theta) * drop,
            angle: theta + spec[3] * .pi / 180
        )
    }

    private static func mouthPath(_ frame: (x: CGFloat, y: CGFloat, angle: CGFloat), _ spec: [CGFloat]) -> Path {
        let ca = cos(frame.angle), sa = sin(frame.angle)
        func at(_ lx: CGFloat, _ ly: CGFloat) -> CGPoint {
            CGPoint(x: frame.x + lx * ca - ly * sa, y: frame.y + lx * sa + ly * ca)
        }
        var path = Path()
        path.move(to: at(-spec[0], 0))
        path.addQuadCurve(to: at(spec[0], 0), control: at(0, spec[1]))
        return path
    }
}

/// The person, not a bot — the roster header and the settings row. A letter
/// rather than a mascot, deliberately: the mascots mean "this is a bot", and
/// giving the human one too would blur the only distinction the roster makes.
struct ProfileAvatar: View {
    let name: String
    var size: CGFloat = 34

    var body: some View {
        Circle()
            .fill(MausPalette.color("green"))
            .frame(width: size, height: size)
            .overlay {
                Text(initial)
                    .font(.system(size: size * 0.45, weight: .semibold))
                    .foregroundStyle(.white)
            }
    }

    private var initial: String {
        String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased()
    }
}

extension MausPalette {
    /// The gradient as raw stops, for `Canvas`, which cannot take a
    /// `LinearGradient` directly.
    static func gradientStops(_ name: String) -> [Gradient.Stop] {
        let base = color(name)
        return [
            .init(color: base.mixed(with: .white, amount: 0.55), location: 0),
            .init(color: base, location: 0.55),
            .init(color: base.mixed(with: .black, amount: 0.42), location: 1),
        ]
    }
}

extension Color {
    init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&value)
        self.init(
            .sRGB,
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255,
            opacity: 1
        )
    }

    /// Linear mix in sRGB, matching the `mix()` the desktop uses to build its
    /// gradient stops. Not perceptually correct, and deliberately so: the
    /// point is to land on the same colours as the other screen.
    func mixed(with other: Color, amount: Double) -> Color {
        #if canImport(UIKit)
        let a = UIColor(self), b = UIColor(other)
        var ar: CGFloat = 0, ag: CGFloat = 0, ab: CGFloat = 0, aa: CGFloat = 0
        var br: CGFloat = 0, bg: CGFloat = 0, bb: CGFloat = 0, ba: CGFloat = 0
        a.getRed(&ar, green: &ag, blue: &ab, alpha: &aa)
        b.getRed(&br, green: &bg, blue: &bb, alpha: &ba)
        let t = CGFloat(amount)
        return Color(
            .sRGB,
            red: Double(ar + (br - ar) * t),
            green: Double(ag + (bg - ag) * t),
            blue: Double(ab + (bb - ab) * t),
            opacity: 1
        )
        #else
        return self
        #endif
    }
}
