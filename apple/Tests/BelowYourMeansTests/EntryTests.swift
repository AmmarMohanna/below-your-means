import Foundation

@main
struct EntryTests {
    static func equal<T: Equatable>(_ a: T, _ b: T) { precondition(a == b) }
    static func isNil(_ a: Any?) { precondition(a == nil) }

    @MainActor static func main() async throws {
        testSuggestionKeepsTypedAmountAndAccount()
        testPrivateAmountAndIncome()
        try testBeirutMidnightAndSnooze()
        let spending = Spending(month: "2026-12", asOf: "2027-01-01", total: 220.05,
                                monthly: [.init(month: "2026-01", total: 0.25), .init(month: "2026-12", total: 220.05)],
                                expenseGroups: [], availableMonths: ["2027-01", "2026-12", "2026-01", "2025-06"], largest: [])
        equal(spending.years, ["2027", "2026", "2025"])
        equal(spending.months, ["2026-12", "2026-01"])
        equal(spending.latestMonth(in: "2025"), "2025-06")
        equal(spending.latestMonth(in: "2027"), spending.currentMonth)
        equal(spending.annualTotal, 220.30)
        print("Draft and calendar checks passed.")
        guard ProcessInfo.processInfo.environment["BYM_LOCAL_URL"] != nil else { return }
        let api = Service()
        precondition(["localhost", "127.0.0.1"].contains(api.base.host))
        try await api.signIn(password: "local-bym-only")
        precondition(api.signedIn)
        let day: Feed = try await api.fetch("/api/transactions?view=day")
        precondition(day.totals != nil)
        let _: Feed = try await api.fetch("/api/transactions?view=history")
        let _: [Purchase] = try await api.fetch("/api/transactions/suggestions", "POST", ["prefix": "co"])
        let _: Accounts = try await api.fetch("/api/accounts")
        let _: Spending = try await api.fetch("/api/analytics")
        let _: [Reminder] = try await api.fetch("/api/reminders")
        let _: Habits = try await api.fetch("/api/lifestyle")
        let _: Holdings = try await api.fetch("/api/metals")
        let _: [Change] = try await api.fetch("/api/history")
        print("Local Worker login and Swift response checks passed.")
    }

    static func testSuggestionKeepsTypedAmountAndAccount() {
        var draft = Draft()
        draft.account = 7
        draft.amount = "9.20"
        draft.choose(Purchase(notes: "Lunch", scope: "business", expense_group: nil, amount: 25), hidden: false)
        let data = draft.body(day: "2026-01-01")
        equal(data["amount"] as? String, "9.20")
        equal(data["account_id"] as? Int, 7)
        equal(data["scope"] as? String, "business")
        isNil(data["expense_group"])
    }

    static func testPrivateAmountAndIncome() {
        var draft = Draft()
        let item = Purchase(notes: "Snack", scope: "personal", expense_group: "luxury", amount: 3.2)
        draft.choose(item, hidden: true)
        equal(draft.amount, "")
        equal(draft.group, "luxury")
        draft.choose(item, hidden: false)
        draft.type = "income"
        let data = draft.body(day: "2026-01-01")
        isNil(data["account_id"])
        isNil(data["expense_group"])
        equal(draft.amount, "3.2")
    }

    static func testBeirutMidnightAndSnooze() throws {
        let instant = try Date("2026-12-31T22:15:00Z", strategy: .iso8601)
        equal(Beirut.day(instant), "2027-01-01")
        let row = Reminder(id: 1, is_active: 1, interval_hours: 1, title: "Walk", next_due_at: "2026-12-31T22:15:00.000Z")
        precondition(row.isDue(instant))
        precondition(!row.isDue(instant.addingTimeInterval(-1)))
    }
}
