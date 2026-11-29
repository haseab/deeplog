import SwiftUI

/// Shared visual language for the native app, based on Retrace's navy palette,
/// SF typography, 4/8/16/24 spacing, and restrained panel treatments.
enum DeepTheme {
    static let background = Color(red: 5/255, green: 17/255, blue: 39/255)
    static let card = Color(red: 9/255, green: 18/255, blue: 38/255)
    static let elevated = Color(red: 29/255, green: 41/255, blue: 58/255)
    static let text = Color(red: 247/255, green: 249/255, blue: 252/255)
    static let muted = Color(red: 150/255, green: 160/255, blue: 181/255)
    static let subtle = Color(red: 121/255, green: 136/255, blue: 160/255)
    static let accent = Color(red: 59/255, green: 130/255, blue: 246/255)
    static let ink = accent
    static let line = elevated
    static let success = Color(red: 34/255, green: 197/255, blue: 94/255)
    static let warning = Color(red: 251/255, green: 146/255, blue: 60/255)
    static let radius: CGFloat = 12
}

struct DeepCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        content.padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(DeepTheme.card, in: RoundedRectangle(cornerRadius: DeepTheme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: DeepTheme.radius, style: .continuous)
                .strokeBorder(DeepTheme.line, lineWidth: 1))
    }
}

struct DeepButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary }
    let kind: Kind
    @Environment(\.isEnabled) private var enabled
    init(_ kind: Kind = .primary) { self.kind = kind }
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .background(kind == .primary ? DeepTheme.accent : DeepTheme.elevated.opacity(0.55),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(kind == .primary ? Color.clear : DeepTheme.line, lineWidth: 1))
            .foregroundStyle(DeepTheme.text)
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.4)
    }
}

struct DeepIconButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minWidth: 44, minHeight: 44)
            .background(DeepTheme.elevated.opacity(configuration.isPressed ? 0.8 : 0.4),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(DeepTheme.line, lineWidth: 1))
    }
}

struct DeepNavigationStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(DeepTheme.background)
            .toolbarBackground(DeepTheme.background, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
    }
}

struct DeepSectionTitle: View {
    let title: String
    let icon: String
    var body: some View {
        Label(title, systemImage: icon)
            .font(.headline)
            .foregroundStyle(DeepTheme.text)
            .labelStyle(.titleAndIcon)
    }
}
