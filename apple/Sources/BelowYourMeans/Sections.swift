import SwiftUI
import Charts

struct Money: View {
    @EnvironmentObject var api: Service
    @ViewState private var accounts: Accounts?
    @ViewState private var savings: Holdings?
    @ViewState private var pending: Scheduled?
    var body: some View {
        List {
            if let accounts {
                Section("Current money") {
                    ForEach(accounts.currentMoney) { account in
                        LabeledContent(account.location, value: api.money(account.amount ?? 0))
                    }
                }
                if let savings {
                    Section("Savings") { LabeledContent("Cash and metals", value: api.money(savings.longTermSavings.total)) }
                }
                schedule("Expected", accounts.expectedMoney)
                schedule("Payables", accounts.payables)
            } else { ProgressView() }
            Link("Manage accounts in the web app", destination: api.base.appendingPathComponent("accounts"))
        }
        .scrollContentBackground(.hidden).background(Color.canvas)
        .task(id: api.revision) { await load() }
        .refreshable { await load() }
        .sheet(item: $pending) { row in
            PaymentSheet(item: row, accounts: accounts?.currentMoney ?? [])
        }
    }
    private func schedule(_ title: String, _ items: [Scheduled]) -> some View {
        Section(title) {
            ForEach(items) { item in
                Button { pending = item } label: {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(item.source)
                            Text(item.expected_date ?? item.pay_date ?? "").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(api.money(item.amount)).monospacedDigit()
                        Image(systemName: "chevron.right").font(.caption)
                    }
                }.buttonStyle(.plain)
            }
        }
    }
    private func load() async {
        do {
            accounts = try await api.fetch("/api/accounts")
            savings = try await api.fetch("/api/metals")
        } catch { api.report(error) }
    }
}

struct PaymentSheet: View {
    @EnvironmentObject var api: Service
    @Environment(\.dismiss) var dismiss
    let item: Scheduled
    let accounts: [Account]
    @ViewState private var selection = 0
    @ViewState private var scope = "personal"
    @ViewState private var error = ""
    var income: Bool { item.expected_date != nil }
    var body: some View {
        VStack(spacing: 18) {
            Text(item.source).font(.headline)
            Text(api.money(item.amount)).font(.largeTitle.bold())
            if income {
                Picker("Scope", selection: $scope) { Text("Personal").tag("personal"); Text("Business").tag("business") }
                    .pickerStyle(.segmented)
            }
            AccountPicker(accounts: accounts, income: income, selection: $selection)
            if !error.isEmpty { Text(error).foregroundStyle(.red) }
            HStack {
                Button("Cancel") { dismiss() }
                Button(income ? "Received" : "Paid") { Task { await complete() } }
                    .buttonStyle(GreenButton()).disabled(!error.isEmpty)
            }.controlSize(.large)
        }.padding(28).frame(minWidth: 300).disabled(api.busy).interactiveDismissDisabled(api.busy)
    }
    private func complete() async {
        await api.perform {
            var body: [String: Any] = ["action": "complete", "id": item.id, "table": income ? "expectedMoney" : "payables",
                                       "date": Beirut.day(Date()), "scope": item.scope ?? scope]
            if selection != 0 { body["account_id"] = selection }
            do {
                let _: Receipt = try await api.fetch("/api/accounts", "PATCH", body)
                dismiss()
            } catch { self.error = "Check Money before trying again." }
            api.revision += 1
        }
    }
}

struct Life: View {
    @EnvironmentObject var api: Service
    @ViewState private var habits: Habits?
    let keys = ["Soboh", "Dohor", "Aaser", "Maghreb", "Ishaa", "Ayaat", "Fasting"]
    var body: some View {
        List {
            Section("Reminders") {
                ForEach(api.reminders) { item in
                    if item.isDue(Date()) { ReminderRow(item: item) }
                    else {
                        LabeledContent(item.title, value: item.is_active == 0 ? "Paused" : item.due?.formatted(date: .abbreviated, time: .shortened) ?? "")
                    }
                }
            }
            if let habits {
                let p = habits.prayers
                let counts = [p.soboh, p.dohor, p.aaser, p.maghreb, p.ishaa, p.ayaat, p.fasting]
                Section("Prayers and fasting") {
                    ForEach(keys.indices, id: \.self) { i in
                        Stepper("\(keys[i])   \(counts[i])", onIncrement: { change(keys[i], 1) },
                                onDecrement: { if counts[i] > 0 { change(keys[i], -1) } })
                    }
                }
                Section("Exercise") {
                    if habits.gymSessions.contains(where: { $0.date == Beirut.day(Date()) }) {
                        Label("Trained today", systemImage: "checkmark.circle.fill")
                    } else {
                        Button("Log today’s workout") {
                            Task { await update("POST", ["type": "gymSession", "date": Beirut.day(Date())]) }
                        }
                    }
                    ForEach(habits.gymSessions.prefix(5)) { Text($0.date) }
                }
            }
            Link("Manage reminders in the web app", destination: api.base.appendingPathComponent("lifestyle"))
        }.disabled(api.busy).scrollContentBackground(.hidden).background(Color.canvas)
            .task(id: api.revision) { await load() }
            .refreshable { await load(); await api.refreshReminders() }
    }
    private func change(_ name: String, _ delta: Int) {
        Task { await update("PUT", ["type": "prayer", "prayer": name.lowercased(), "delta": delta]) }
    }
    private func update(_ method: String, _ body: [String: Any]) async {
        await api.perform {
            let _: Receipt = try await api.fetch("/api/lifestyle", method, body)
            await load()
        }
    }
    private func load() async {
        do { habits = try await api.fetch("/api/lifestyle") } catch { api.report(error) }
    }
}

struct Dashboard: View {
    @Environment(\.scenePhase) private var phase
    @EnvironmentObject var api: Service
    @ViewState private var today = Beirut.day(Date())
    @ViewState private var data: Spending?
    @ViewState private var month = ""
    @ViewState private var scope = "all"
    var body: some View {
        List {
            Picker("Scope", selection: $scope) {
                Text("All").tag("all"); Text("Personal").tag("personal"); Text("Business").tag("business")
            }.pickerStyle(.segmented)
            if let data {
                Picker("Year", selection: Binding(get: { data.year }, set: { year in
                    let latest = data.latestMonth(in: year)
                    month = latest == data.currentMonth ? "" : latest
                })) {
                    ForEach(data.years, id: \.self) { Text($0).tag($0) }
                }
                Picker("Month", selection: Binding(get: { data.month }, set: { value in
                    month = value == data.currentMonth ? "" : value
                })) {
                    ForEach(data.months, id: \.self) { value in
                        let index = (Int(value.suffix(2)) ?? 1) - 1
                        Text(Beirut.calendar.monthSymbols[index]).tag(value)
                    }
                }
                Section("Expenses · " + data.month) {
                    Text(api.money(data.total)).font(.largeTitle.bold()).foregroundStyle(Color.evergreen)
                    LabeledContent(data.year + (data.asOf.hasPrefix(data.year) ? " to date" : " total"),
                                   value: api.money(data.annualTotal))
                    if !api.hidden {
                        Chart(data.monthly, id: \.month) { row in
                            BarMark(x: .value("Month", String(row.month.suffix(2))), y: .value("Expenses", row.total))
                                .cornerRadius(4).foregroundStyle(Color.evergreen.opacity(row.month == data.month ? 1 : 0.3))
                        }.frame(height: 155)
                    }
                }
                if scope == "personal" {
                    Section("Personal expenses") {
                        ForEach(data.expenseGroups, id: \.group) { LabeledContent($0.group.capitalized, value: api.money($0.total)) }
                    }
                }
                Section("Purchases of $200 or more") {
                    ForEach(data.largest) { LabeledContent($0.label, value: api.money($0.amount)) }
                }
            } else { ProgressView() }
        }.scrollContentBackground(.hidden).background(Color.canvas)
            .task(id: phase) {
                while phase == .active && !Task.isCancelled {
                    today = Beirut.day(Date())
                    try? await Task.sleep(for: .seconds(60))
                }
            }
            .task(id: dashboardPath + today + String(api.revision)) { await load() }
            .refreshable { await load() }
    }
    private var dashboardPath: String { "/api/analytics?scope=\(scope)&month=\(month)" }

    private func load() async {
        let query = dashboardPath
        do {
            let result: Spending = try await api.fetch(query)
            guard !Task.isCancelled, query == dashboardPath else { return }
            data = result
        } catch { api.report(error) }
    }
}

struct Settings: View {
    @EnvironmentObject var api: Service
    @ViewState private var changes: [Change] = []
    @ViewState private var selected: Change?
    var body: some View {
        List {
            Toggle("Hide amounts", isOn: $api.hidden)
            Link("Exports and notifications in the web app", destination: api.base.appendingPathComponent("settings"))
            Button("Sign out", role: .destructive) { api.signOut() }.disabled(api.busy)
            Section("Recent changes") {
                ForEach(changes) { row in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(row.name)
                            Text(row.action.capitalized + " · " + row.created_at + " UTC").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if row.undoable == true { Button("Undo") { selected = row }.disabled(api.busy) }
                    }
                }
            }
        }.navigationTitle("Settings").task { await load() }
            .alert("Undo this change?", isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }), presenting: selected) { row in
                Button("Cancel", role: .cancel) {}
                Button("Undo", role: .destructive) {
                    Task {
                        await api.perform {
                            let _: Receipt = try await api.fetch("/api/history", "POST", ["auditId": row.id])
                            api.revision += 1
                            await load()
                            await api.refreshReminders()
                        }
                    }
                }
            } message: { row in Text(row.name) }
    }
    private func load() async {
        do { changes = try await api.fetch("/api/history") } catch { api.report(error) }
    }
}
