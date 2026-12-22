import SwiftUI

extension Color {
    static let evergreen = Color(red: 0.031, green: 0.45, blue: 0.306)
    static let pine = Color(red: 0.027, green: 0.243, blue: 0.192)
    static let paleMint = Color(red: 0.875, green: 0.96, blue: 0.91)
    static let canvas = Color(red: 0.949, green: 0.969, blue: 0.957)
    static let seafoam = Color(red: 0.737, green: 1, blue: 0.859)
}

extension View {
    func card() -> some View {
        padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(.white, in: RoundedRectangle(cornerRadius: 19, style: .continuous))
    }
}

@main
struct BelowYourMeansApp: App {
    @StateObject private var service = Service()
    var body: some Scene {
        WindowGroup {
            Root().environmentObject(service)
                .environment(\.timeZone, Beirut.zone)
                .environment(\.calendar, Beirut.calendar)
                .tint(.evergreen).preferredColorScheme(.light)
                #if os(macOS)
                .frame(minWidth: 430, minHeight: 640)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 520, height: 860)
        #endif
    }
}

struct Root: View {
    @EnvironmentObject var api: Service
    @Environment(\.scenePhase) var phase
    @ViewState private var section = 0
    @ViewState private var password = ""
    var body: some View {
        Group {
            if api.signedIn {
                TabView(selection: $section) {
                    Screen(title: "Today") { Today() }.tabItem { Label("Today", systemImage: "sun.max") }.tag(0)
                    Screen(title: "Money") { Money() }.tabItem { Label("Money", systemImage: "wallet.bifold") }.tag(1)
                    Screen(title: "Life") { Life() }.tabItem { Label("Life", systemImage: "moon") }.tag(2)
                    Screen(title: "Dashboard") { Dashboard() }.tabItem { Label("Dashboard", systemImage: "chart.bar") }.tag(3)
                }
                .task { await api.refreshReminders() }
                .onChange(of: phase) { _, value in
                    if value == .active { Task { await api.refreshReminders() } }
                }
                .privacySensitive()
            } else {
                VStack(spacing: 20) {
                    Image(systemName: "water.waves").font(.system(size: 46)).foregroundStyle(Color.evergreen)
                    Text("BelowYourMeans").font(.largeTitle.bold()).lineLimit(1).minimumScaleFactor(0.75)
                    if api.base.scheme == "http" {
                        Text("Local preview · Sample data").foregroundStyle(.secondary)
                    }
                    SecureField("Password", text: $password).textFieldStyle(.roundedBorder)
                        .onSubmit { signIn() }
                    Button(action: signIn) { Text("Sign in").frame(maxWidth: .infinity) }
                        .buttonStyle(GreenButton()).disabled(password.isEmpty || api.busy)
                }
                .controlSize(.large).padding(28).frame(maxWidth: 390)
                .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas)
            }
        }
        .alert("BelowYourMeans", isPresented: Binding(get: { api.error != nil }, set: { if !$0 { api.error = nil } })) {
            Button("OK") { api.error = nil }
        } message: { Text(api.error ?? "") }
    }
    private func signIn() {
        guard !password.isEmpty else { return }
        Task {
            await api.perform {
                try await api.signIn(password: password)
                password = ""
                section = 0
            }
        }
    }
}

struct Screen<Content: View>: View {
    @EnvironmentObject var api: Service
    let title: String
    @ViewBuilder var content: () -> Content
    var body: some View {
        NavigationStack {
            content()
                .navigationTitle(title)
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button { api.hidden.toggle() } label: {
                            Label(api.hidden ? "Show amounts" : "Hide amounts", systemImage: api.hidden ? "eye.slash" : "eye")
                        }
                        NavigationLink { Settings() } label: { Label("Settings", systemImage: "gearshape") }
                    }
                }
        }
    }
}

struct GreenButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    var secondary = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(.semibold))
            .padding(.horizontal, 14).frame(minHeight: 44)
            .foregroundStyle(secondary || !enabled ? Color.pine : Color.white)
            .background(enabled ? (secondary ? Color.paleMint : Color.evergreen) : Color.canvas,
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(!enabled ? 0.6 : configuration.isPressed ? 0.75 : 1)
            .contentShape(Rectangle())
    }
}

struct ReminderRow: View {
    @EnvironmentObject var api: Service
    let item: Reminder
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.title).font(.headline)
            HStack {
                Button("Snooze 15 min") { Task { await api.reminder(item, action: "snooze") } }.buttonStyle(GreenButton(secondary: true))
                Button("Done") { Task { await api.reminder(item, action: "done") } }.buttonStyle(GreenButton())
            }.controlSize(.large).disabled(api.busy)
        }
    }
}

// Use the SwiftUI property wrapper on command-line SDKs without the State macro plugin.
typealias ViewState<Value> = SwiftUI.State<Value>
