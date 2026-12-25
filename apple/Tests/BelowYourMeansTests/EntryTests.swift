import Foundation

@main
struct EntryTests {
    static func equal<T: Equatable>(_ a: T, _ b: T) { precondition(a == b) }
    static func isNil(_ a: Any?) { precondition(a == nil) }

    @MainActor static func main() async throws {
        try testEditingEntry()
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
        let _: Accounts = try await api.fetch("/api/accounts")
        let _: Spending = try await api.fetch("/api/analytics")
        let _: [Reminder] = try await api.fetch("/api/reminders")
        let _: Habits = try await api.fetch("/api/lifestyle")
        let _: Holdings = try await api.fetch("/api/metals")
        let _: [Change] = try await api.fetch("/api/history")
        print("Local Worker login and Swift response checks passed.")
    }

    static func testEditingEntry() throws {
        let entry = Entry(id: 4, date: "2026-03-29", category: "Other", type: "expense", scope: "personal",
                          amount: 9.25, notes: "Lunch", expense_group: "luxury", account_id: 7)
        var draft = Draft(entry: entry)
        guard let date = entry.calendarDate else { throw ServiceError.incompatible }
        let day = Beirut.day(date)
        equal(day, entry.date)
        let data = draft.body(day: day)
        equal(data["amount"] as? String, "9.25")
        equal(data["account_id"] as? Int, 7)
        equal(data["notes"] as? String, "Lunch")
        equal(data["expense_group"] as? String, "luxury")
        draft.account = 0
        draft.type = "income"
        draft.scope = "business"
        draft.amount = "15,45"
        let edited = draft.body(day: "2026-01-01")
        isNil(edited["account_id"])
        isNil(edited["expense_group"])
        equal(edited["amount"] as? String, "15.45")
        equal(edited["date"] as? String, "2026-01-01")
        equal(edited["scope"] as? String, "business")
    }

    static func testBeirutMidnightAndSnooze() throws {
        let instant = try Date("2026-12-31T22:15:00Z", strategy: .iso8601)
        equal(Beirut.day(instant), "2027-01-01")
        let row = Reminder(id: 1, is_active: 1, interval_hours: 1, title: "Walk", next_due_at: "2026-12-31T22:15:00.000Z")
        precondition(row.isDue(instant))
        precondition(!row.isDue(instant.addingTimeInterval(-1)))
    }
}
