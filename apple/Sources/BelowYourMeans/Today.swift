import SwiftUI

struct Today: View {
    @EnvironmentObject var api: Service
    @ViewState private var date = Date()
    @ViewState private var history = false
    @ViewState private var month = ""
    @ViewState private var feed: Feed?
    @ViewState private var rows: [Entry] = []
    @ViewState private var next: String?
    @ViewState private var loading = false
    @ViewState private var request = UUID()
    @ViewState private var draft = Draft()
    @ViewState private var deletion: Entry?
    @ViewState private var editing: Entry?
    @ViewState private var uncertain = false
    @ViewState private var notice = ""
    @ViewState private var now = Date()
    private var today: String { Beirut.day(now) }

    private var day: String { Beirut.day(date) }
    private var query: String {
        history ? "view=history&date=\(day)&month=\(month)" : "view=day&date=\(day)"
    }
    private var days: [String] { Array(Set(rows.map(\.date))).sorted(by: >) }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                if let totals = feed?.totals { summary(totals) }
                HStack {
                    DatePicker("Date", selection: $date, in: ...Date(), displayedComponents: .date).labelsHidden()
                        .onChange(of: date) { _, _ in history = false }
                    Spacer()
                    Button("Today") { history = false; date = Date() }.buttonStyle(.bordered)
                }.disabled(api.busy)
                if !history, let accounts = feed?.accounts { composer(accounts) }
                Picker("Entries", selection: $history) {
                    Text("Day").tag(false)
                    Text("History").tag(true)
                }.pickerStyle(.segmented).disabled(api.busy)
                if history {
                    Picker("Month", selection: $month) {
                        Text("All months").tag("")
                        if !month.isEmpty && feed?.months?.contains(month) != true {
                            Text(month).tag(month)
                        }
                        ForEach(feed?.months ?? [], id: \.self) { Text($0).tag($0) }
                    }
                } else if day == today {
                    let due = api.reminders.filter { $0.isDue(now) }
                    if !due.isEmpty {
                        VStack(alignment: .leading, spacing: 12) {
                            Label("Due now", systemImage: "bell").foregroundStyle(Color.evergreen)
                            ForEach(due) { item in Divider(); ReminderRow(item: item) }
                        }.card()
                    }
                }
                if loading { ProgressView() }
                if !loading && feed == nil { Button("Reload entries") { Task { await load() } } }
                if !loading && feed != nil && rows.isEmpty { Text("No entries yet.").foregroundStyle(.secondary) }
                ForEach(days, id: \.self) { key in dayGroup(key) }
                if let next { Button("Show earlier entries") { Task { await load(before: next) } }.disabled(loading) }
            }.frame(maxWidth: 640).padding().frame(maxWidth: .infinity)
        }
        .background(Color.canvas).scrollDismissesKeyboard(.interactively)
        .task {
            while !Task.isCancelled {
                let instant = Date()
                if day == today && today != Beirut.day(instant) { date = instant }
                now = instant
                try? await Task.sleep(for: .seconds(15))
            }
        }
        .task(id: query + "#" + String(api.revision)) { await load() }
        .sheet(item: $editing) { entry in
            if let entryDate = entry.calendarDate {
                EntryEditor(entry: entry, date: entryDate, accounts: feed?.accounts ?? [])
            } else {
                Text("Invalid entry date.").padding()
                Button("Close") { editing = nil }.padding()
            }
        }
        .refreshable { await load(); await api.refreshReminders() }
        .alert("Delete this entry?", isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } }), presenting: deletion) { entry in
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive) {
                Task {
                    await api.perform {
                        defer { api.revision += 1 }
                        let _: Receipt = try await api.fetch("/api/transactions", "PATCH", ["action": "bulkDelete", "ids": [entry.id]])
                    }
                }
            }
        } message: { entry in
            Text(entry.account_id == nil ? entry.title : "\(entry.title)\nThis will also reverse the balance change.")
        }
    }

    private func summary(_ totals: Totals) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(history && !month.isEmpty ? month : date.formatted(Date.FormatStyle(timeZone: Beirut.zone).month(.wide).year()))
                .font(.subheadline.weight(.medium))
            HStack {
                figure("Expenses", totals.expense)
                figure("Income", totals.income).foregroundStyle(Color.seafoam)
            }
        }.foregroundStyle(.white).padding(19)
            .background(LinearGradient(colors: [Color.pine, .evergreen], startPoint: .topLeading, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: 20))
    }
    private func figure(_ label: String, _ amount: Double) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.subheadline)
            Text(api.money(amount)).font(.title2.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func composer(_ accounts: [Account]) -> some View {
        VStack(spacing: 8) {
            EntryFields(draft: $draft, accounts: accounts, hideAmount: false)
            Button { Task { await save() } } label: {
                Label("Add entry", systemImage: "plus").frame(maxWidth: .infinity)
            }.buttonStyle(GreenButton())
                .disabled(loading || uncertain || draft.amount.isEmpty)
            if uncertain {
                Text("Check your entries before trying again.").foregroundStyle(.red)
                Button("I checked my entries") { uncertain = false }
            } else if !notice.isEmpty { Text(notice).font(.caption).foregroundStyle(Color.evergreen) }
        }.card().disabled(api.busy)
    }

    private func dayGroup(_ key: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(key == today ? "Today" : key).font(.subheadline.bold()).foregroundStyle(.secondary)
            ForEach(rows.filter { $0.date == key }) { row in
                Divider()
                HStack {
                    VStack(alignment: .leading) {
                        Text(row.title)
                        let location = feed?.accounts?.first { $0.id == row.account_id }?.location
                        Text([row.classification, location].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text((row.type == "income" ? "+" : "−") + api.money(row.amount))
                        .monospacedDigit().foregroundStyle(row.type == "income" ? Color.evergreen : Color.primary)
                    Button { notice = ""; editing = row } label: {
                        Image(systemName: "pencil").frame(width: 44, height: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).foregroundStyle(Color.evergreen)
                        .accessibilityLabel("Edit \(row.title)").disabled(api.busy || loading)
                }
                .contentShape(Rectangle())
                .contextMenu {
                    Button(role: .destructive) { deletion = row } label: { Label("Delete entry", systemImage: "trash") }
                        .disabled(api.busy || loading)
                }
            }
        }.card()
    }

    private func load(before: String? = nil) async {
        let id = UUID()
        request = id
        loading = true
        defer { if id == request { loading = false } }
        if before == nil { rows = []; next = nil }
        do {
            let path = "/api/transactions?" + query + (before.map { "&before=" + $0 } ?? "")
            let page: Feed = try await api.fetch(path)
            guard request == id else { return }
            if before == nil {
                guard let accounts = page.accounts, page.totals != nil else { throw ServiceError.incompatible }
                feed = page
                if !accounts.contains(where: { $0.id == draft.account }) { draft.account = 0 }
            }
            rows.append(contentsOf: page.entries)
            next = page.next
        } catch {
            if request == id && before == nil && !Task.isCancelled { feed = nil }
            if !Task.isCancelled { api.report(error is DecodingError ? ServiceError.incompatible : error) }
        }
    }

    private func save() async {
        await api.perform {
            notice = ""
            do {
                let receipt: Receipt = try await api.fetch("/api/transactions", "POST", draft.body(day: day))
                guard receipt.success, receipt.id != nil else { throw URLError(.badServerResponse) }
                draft = Draft()
                notice = "Entry added."
                api.revision += 1
            } catch let error as ServiceError { throw error }
            catch { uncertain = true; await load() }
        }
    }
}

private struct EntryFields: View {
    @Binding var draft: Draft
    let accounts: [Account]
    let hideAmount: Bool

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { choices.fixedSize(horizontal: true, vertical: false) }
            VStack { choices }
        }.pickerStyle(.segmented).labelsHidden()
        HStack {
            Text("$").foregroundStyle(.secondary)
            if hideAmount {
                Text("••••").accessibilityLabel("Amount hidden")
            } else {
                TextField("0.00", text: $draft.amount).accessibilityLabel("Amount in US dollars")
                    #if os(iOS)
                    .keyboardType(.decimalPad)
                    #endif
            }
        }.font(.system(.largeTitle, design: .rounded, weight: .semibold)).textFieldStyle(.plain)
        TextField("Description", text: $draft.notes).textFieldStyle(.plain).frame(minHeight: 36)
        Divider()
        if draft.type == "expense" && draft.scope == "personal" {
            Picker("Expense group", selection: $draft.group) {
                Text("Usual").tag("usual"); Text("Luxury").tag("luxury"); Text("Charity").tag("charity")
            }.pickerStyle(.segmented).labelsHidden()
        }
        if !accounts.isEmpty {
            AccountPicker(accounts: accounts, income: draft.type == "income", selection: $draft.account)
        }
    }

    @ViewBuilder private var choices: some View {
        Picker("Type", selection: $draft.type) { Text("Expense").tag("expense"); Text("Income").tag("income") }
        Picker("Scope", selection: $draft.scope) { Text("Personal").tag("personal"); Text("Business").tag("business") }
    }
}

private struct EntryEditor: View {
    @EnvironmentObject var api: Service
    @Environment(\.dismiss) private var dismiss
    let entry: Entry
    let accounts: [Account]
    @ViewState private var date: Date
    @ViewState private var draft: Draft
    @ViewState private var message = ""
    @ViewState private var uncertain = false

    init(entry: Entry, date: Date, accounts: [Account]) {
        self.entry = entry
        self.accounts = accounts
        _date = ViewState(initialValue: date)
        _draft = ViewState(initialValue: Draft(entry: entry))
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                HStack {
                    Text("Edit entry").font(.title2.bold())
                    Spacer()
                    Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                }
                DatePicker("Date", selection: $date, in: ...Date(), displayedComponents: .date)
                EntryFields(draft: $draft, accounts: accounts, hideAmount: api.hidden)
                if !message.isEmpty { Text(message).foregroundStyle(.red) }
                Button { Task { await save() } } label: {
                    Text("Save changes").frame(maxWidth: .infinity)
                }.buttonStyle(GreenButton()).disabled(draft.amount.isEmpty || uncertain)
            }.card().padding().disabled(api.busy)
        }
        .background(Color.canvas).interactiveDismissDisabled(api.busy)
        #if os(macOS)
        .frame(width: 480, height: 540)
        #endif
    }

    private func save() async {
        await api.perform {
            message = ""
            do {
                let receipt: Receipt = try await api.fetch("/api/transactions/\(entry.id)", "PUT", draft.body(day: Beirut.day(date)))
                guard receipt.success, receipt.id == entry.id else { throw URLError(.badServerResponse) }
                api.revision += 1
                dismiss()
            } catch let error as ServiceError {
                message = error.localizedDescription
            } catch {
                uncertain = true
                message = "Could not confirm the change. Close this window and check the entry."
                api.revision += 1
            }
        }
    }
}

struct AccountPicker: View {
    let accounts: [Account]
    let income: Bool
    @Binding var selection: Int

    private var caption: some View {
        Label(income ? "Deposit into" : "Pay from", systemImage: "wallet.bifold")
            .font(.subheadline.weight(.medium)).foregroundStyle(Color.pine)
    }
    var body: some View {
        if !accounts.isEmpty {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    caption.fixedSize()
                    Spacer(minLength: 4)
                    HStack(spacing: 6) { options }.fixedSize()
                }
                VStack(alignment: .leading, spacing: 5) {
                    caption
                    ScrollViewReader { proxy in
                        ScrollView(.horizontal) {
                            HStack(spacing: 6) { options }.padding(.horizontal, 1)
                        }
                        .onChange(of: selection, initial: true) { _, id in
                            proxy.scrollTo(id)
                        }
                    }
                }
            }.accessibilityElement(children: .contain)
        }
    }

    @ViewBuilder private var options: some View {
        option(0, "None").id(0)
        ForEach(accounts) { account in option(account.id, account.location) }
    }

    private func option(_ id: Int, _ title: String) -> some View {
        let active = selection == id
        return Button {
            selection = id
        } label: {
            HStack(spacing: 4) {
                if active { Image(systemName: "checkmark").font(.caption.bold()) }
                Text(title).fixedSize()
            }
            .font(.subheadline.weight(.medium)).foregroundStyle(Color.pine)
            .padding(.horizontal, 12).padding(.vertical, 7).frame(minHeight: 36)
            .background(active ? Color.paleMint : .white, in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(active ? Color.evergreen : Color.pine.opacity(0.28)))
            .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityLabel(id == 0 ? "None, no balance change" : title)
            .accessibilityAddTraits(active ? .isSelected : [])
    }
}
