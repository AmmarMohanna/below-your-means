import Foundation
import SwiftUI

enum Beirut {
    static let zone = TimeZone(identifier: "Asia/Beirut")!
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }
    static func day(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}

struct Account: Decodable, Identifiable {
    let id: Int
    let location: String
    let amount: Double?
}
struct Entry: Decodable, Identifiable {
    let id: Int
    let date, category, type, scope: String
    let amount: Double
    let notes, expense_group: String?
    let account_id: Int?
    var calendarDate: Date? {
        try? Date(date, strategy: Date.ISO8601FormatStyle(timeZone: Beirut.zone).year().month().day())
    }
    var title: String { notes?.isEmpty == false ? notes! : category }
    var classification: String { scope == "business" ? "Business" : (type == "expense" ? (expense_group ?? "usual").capitalized : "Income") }
}
struct Totals: Decodable { let expense, income: Double }
struct Feed: Decodable {
    let entries: [Entry]
    let totals: Totals?
    let accounts: [Account]?
    let next: String?
    let months: [String]?
}
struct Draft {
    var amount = "", notes = "", type = "expense", scope = "personal", group = "usual"
    var account = 0

    init() {}

    init(entry: Entry) {
        amount = String(entry.amount)
        notes = entry.notes ?? ""
        type = entry.type
        scope = entry.scope
        group = entry.expense_group ?? "usual"
        account = entry.account_id ?? 0
    }

    func body(day: String) -> [String: Any] {
        var data: [String: Any] = ["amount": amount.replacingOccurrences(of: ",", with: "."),
                                  "notes": notes, "type": type, "scope": scope, "date": day]
        if type == "expense" && scope == "personal" { data["expense_group"] = group }
        if account > 0 { data["account_id"] = account }
        return data
    }
}
struct Reminder: Decodable, Identifiable {
    let id, is_active, interval_hours: Int
    let title, next_due_at: String
    var due: Date? {
        (try? Date(next_due_at, strategy: .iso8601.time(includingFractionalSeconds: true))) ??
        (try? Date(next_due_at, strategy: .iso8601))
    }
    func isDue(_ now: Date) -> Bool { is_active == 1 && (due ?? .distantFuture) <= now }
}
struct Scheduled: Decodable, Identifiable {
    let id: Int
    let source: String
    let amount: Double
    let pay_date, expected_date, scope: String?
}
struct Accounts: Decodable {
    let currentMoney: [Account]
    let expectedMoney, payables: [Scheduled]
}
struct Holdings: Decodable {
    struct Savings: Decodable { let total: Double }
    let longTermSavings: Savings
}
struct Spending: Decodable {
    struct Group: Decodable { let group: String; let total: Double }
    struct Month: Decodable { let month: String; let total: Double }
    struct PurchaseRow: Decodable, Identifiable { let id: Int; let label, date: String; let amount: Double }
    let month, asOf: String
    let total: Double
    let monthly: [Month]
    let expenseGroups: [Group]
    let availableMonths: [String]
    let largest: [PurchaseRow]

    var year: String { String(month.prefix(4)) }
    var currentMonth: String { String(asOf.prefix(7)) }
    var years: [String] {
        var choices = Set(availableMonths.map { String($0.prefix(4)) })
        if let currentYear = Int(asOf.prefix(4)) { choices.insert(String(currentYear - 1)) }
        return choices.sorted(by: >)
    }
    var months: [String] { availableMonths.filter { $0.hasPrefix(year) } }
    var annualTotal: Double { monthly.reduce(0) { $0 + ($1.total * 100).rounded() } / 100 }

    func latestMonth(in year: String) -> String {
        availableMonths.first { $0.hasPrefix(year) } ?? year + "-12"
    }
}
struct Habits: Decodable {
    struct Prayers: Decodable { let soboh, dohor, aaser, maghreb, ishaa, ayaat, fasting: Int }
    struct Session: Decodable, Identifiable { let id: Int; let date: String }
    let prayers: Prayers
    let gymSessions: [Session]
}
struct Receipt: Decodable { let success: Bool; let id: Int? }
struct Change: Decodable, Identifiable {
    let id: Int
    let table_name, action, created_at: String
    let undoable: Bool?
    struct Record: Decodable { let notes, location, title, source, category: String? }
    let before, after: Record?
    var name: String {
        let record = after ?? before
        let text = record?.title ?? record?.location ?? record?.source ?? record?.notes ?? record?.category
        return text?.isEmpty == false ? text! : table_name.replacingOccurrences(of: "_", with: " ").capitalized
    }
}
enum ServiceError: LocalizedError {
    case rejected(String), incompatible
    var errorDescription: String? {
        switch self {
        case .rejected(let text): return text
        case .incompatible: return "This server needs the new Today API. Check the release before saving."
        }
    }
}

@MainActor
final class Service: ObservableObject {
    @Published var signedIn = false
    @Published var error: String?
    @Published var busy = false
    @Published var revision = 0
    @Published var reminders: [Reminder] = []
    @Published var hidden = UserDefaults.standard.bool(forKey: "amountsHidden") {
        didSet { UserDefaults.standard.set(hidden, forKey: "amountsHidden") }
    }
    let base: URL
    private var session = URLSession(configuration: .ephemeral)

    init() {
        #if DEBUG
        let local = ProcessInfo.processInfo.environment["BYM_LOCAL_URL"] ?? (Bundle.main.object(forInfoDictionaryKey: "BYMLocalURL") as? String)
        if let url = local.flatMap(URL.init(string:)),
           ["localhost", "127.0.0.1"].contains(url.host) {
            base = url
            return
        }
        #endif
        base = URL(string: "https://below-your-means.mohannaammar.workers.dev")!
    }

    func money(_ amount: Double) -> String {
        hidden ? "••••" : amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }

    func fetch<T: Decodable>(_ path: String, _ method: String = "GET", _ body: [String: Any]? = nil) async throws -> T {
        var request = URLRequest(url: URL(string: path, relativeTo: base)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.httpMethod = method
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 401 || http.url?.path == "/login" {
            signedIn = false
            throw ServiceError.rejected(path == "/api/auth/login" ? "Check your password." : "Please sign in again.")
        }
        guard (200...299).contains(http.statusCode) else {
            if http.statusCode >= 500 { throw URLError(.badServerResponse) }
            let message = try? JSONDecoder().decode([String: String].self, from: data)
            throw ServiceError.rejected(message?["error"] ?? "Check your entries and refresh.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func signIn(password: String) async throws {
        struct Login: Decodable { let success: Bool; let paymentAccounts: Bool? }
        let login: Login = try await fetch("/api/auth/login", "POST", ["password": password])
        guard login.success && login.paymentAccounts == true else {
            signOut()
            throw ServiceError.incompatible
        }
        signedIn = true
    }

    func signOut() {
        session.invalidateAndCancel()
        session = URLSession(configuration: .ephemeral)
        signedIn = false
        reminders = []
        revision = 0
    }

    func perform(_ action: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await action() } catch { report(error) }
    }

    func report(_ failure: Error) {
        if Task.isCancelled || (failure as? URLError)?.code == .cancelled { return }
        error = failure.localizedDescription
    }

    func refreshReminders() async {
        do { reminders = try await fetch("/api/reminders") } catch { report(error) }
    }

    func reminder(_ item: Reminder, action: String) async {
        await perform {
            // Ignore stale taps when the scheduled time has changed.
            let _: Receipt = try await fetch("/api/reminders", "PUT",
                ["id": item.id, "action": action, "minutes": 15, "dueAt": item.next_due_at])
        }
        await refreshReminders()
    }
}
