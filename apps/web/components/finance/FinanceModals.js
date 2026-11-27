"use client";

import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { ACCOUNT_KINDS, EXPENSE_CATEGORIES, formatDate, money, sortFinanceAccounts } from "./financeUtils";

function AccountOptions({ accounts = [] }) {
  return sortFinanceAccounts(accounts).map((acc) => (
    <option key={acc.id} value={acc.id}>
      {acc.name} ({money(acc.balancePkr)})
    </option>
  ));
}

function ModalShell({ title, onClose, children, maxWidth }) {
  return (
    <div className="fin-modalOverlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fin-modal" style={maxWidth ? { maxWidth } : undefined}>
        <div className="fin-modalHead">
          <h3>{title}</h3>
          <button type="button" className="fin-iconBtn fin-iconBtn-sm" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ============================================================================
   1. Unified Record Entry Modal (Expense / Income / Transfer)
   ============================================================================ */
export function RecordEntryModal({
  accounts,
  initialMode = "expense", // "expense" | "income" | "transfer"
  defaultAccountId = "",
  defaultIncomeType = "other_income",
  defaultExpenseType = "business_expense",
  postexReceivablePkr = 0,
  busy,
  onClose,
  onSubmitTransaction,
  onSubmitTransfer,
}) {
  const sorted = sortFinanceAccounts(accounts);
  const primaryBank = sorted.find((a) => a.kind === "bank") || sorted[0];

  const [mode, setMode] = useState(initialMode);
  const [expenseType, setExpenseType] = useState(defaultExpenseType);
  const [incomeType, setIncomeType] = useState(defaultIncomeType);
  const [category, setCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [customCategory, setCustomCategory] = useState("");

  const [amount, setAmount] = useState(
    initialMode === "income" && defaultIncomeType === "postex_bank_receipt" && postexReceivablePkr > 0
      ? String(Math.round(postexReceivablePkr))
      : ""
  );
  const [accountId, setAccountId] = useState(
    defaultAccountId ||
      (initialMode === "income" && defaultIncomeType === "postex_bank_receipt" ? primaryBank?.id : sorted[0]?.id) ||
      ""
  );
  const [toAccountId, setToAccountId] = useState(
    sorted.find((a) => String(a.id) !== String(defaultAccountId || sorted[0]?.id))?.id || ""
  );
  const [title, setTitle] = useState(
    initialMode === "income" && defaultIncomeType === "postex_bank_receipt" ? "Courier bank payout receipt" : ""
  );
  const [counterparty, setCounterparty] = useState(
    initialMode === "income" && defaultIncomeType === "postex_bank_receipt" ? "Courier COD Payout" : ""
  );
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");

  const numAmount = Number(amount || 0);
  const fromAcc = sorted.find((a) => String(a.id) === String(accountId));
  const toAcc = sorted.find((a) => String(a.id) === String(toAccountId));
  const isWithdrawal = expenseType === "owner_withdrawal";

  function handleIncomeTypeChange(next) {
    setIncomeType(next);
    if (next === "postex_bank_receipt") {
      if (primaryBank) setAccountId(primaryBank.id);
      if (!title) setTitle("Courier bank payout receipt");
      if (!counterparty) setCounterparty("Courier COD Payout");
      if (!amount && postexReceivablePkr > 0) setAmount(String(Math.round(postexReceivablePkr)));
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!(numAmount > 0)) return;

    if (mode === "transfer") {
      if (!accountId || !toAccountId || accountId === toAccountId) return;
      await onSubmitTransfer({
        fromAccountId: accountId,
        toAccountId,
        amountPkr: numAmount,
        occurredOn: date,
        reference,
        title: title.trim() || "Account transfer",
      });
      return;
    }

    if (!accountId) return;

    if (mode === "expense") {
      const finalCategory = isWithdrawal
        ? "Owner withdrawal"
        : category === "Other" && customCategory.trim()
          ? customCategory.trim()
          : category;
      const finalTitle = title.trim() || (isWithdrawal ? "Owner withdrawal" : finalCategory);
      await onSubmitTransaction(
        {
          entryType: expenseType,
          accountId,
          category: finalCategory,
          title: finalTitle,
          counterparty,
          amountPkr: numAmount,
          occurredOn: date,
          reference,
          note,
        },
        isWithdrawal ? "Owner withdrawal recorded." : "Expense recorded."
      );
      return;
    }

    // Income
    const finalTitle =
      title.trim() ||
      (incomeType === "postex_bank_receipt"
        ? `Courier payout${reference ? `: ${reference}` : ""}`
        : incomeType === "owner_investment"
          ? "Owner capital added"
          : "Business income");
    await onSubmitTransaction(
      {
        entryType: incomeType,
        accountId,
        category:
          incomeType === "owner_investment"
            ? "Owner capital"
            : incomeType === "postex_bank_receipt"
              ? "Courier payout"
              : "Business income",
        title: finalTitle,
        counterparty,
        amountPkr: numAmount,
        occurredOn: date,
        reference,
        note,
      },
      "Receipt recorded."
    );
  }

  const canSubmit =
    !busy &&
    numAmount > 0 &&
    Boolean(accountId) &&
    (mode !== "transfer" || (Boolean(toAccountId) && accountId !== toAccountId));

  return (
    <ModalShell title="Record Entry" onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div className="fin-modalBody">
          <div className="fin-segmented" style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
            {[
              ["expense", "Expense"],
              ["income", "Income"],
              ["transfer", "Transfer"],
            ].map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`fin-segBtn ${mode === val ? "active" : ""}`}
                style={{ justifyContent: "center" }}
                onClick={() => setMode(val)}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "expense" && (
            <>
              <div className="fin-pills">
                <button
                  type="button"
                  className={`fin-pill ${!isWithdrawal ? "active" : ""}`}
                  onClick={() => setExpenseType("business_expense")}
                >
                  Business Expense
                </button>
                <button
                  type="button"
                  className={`fin-pill ${isWithdrawal ? "active" : ""}`}
                  onClick={() => setExpenseType("owner_withdrawal")}
                >
                  Owner Withdrawal
                </button>
              </div>

              {!isWithdrawal && (
                <div className="fin-field">
                  <label>Category</label>
                  <div className="fin-chips">
                    {EXPENSE_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        className={`fin-chip ${category === cat ? "active" : ""}`}
                        onClick={() => setCategory(cat)}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {mode === "income" && (
            <div className="fin-field">
              <label>Receipt Type</label>
              <select value={incomeType} onChange={(e) => handleIncomeTypeChange(e.target.value)}>
                <option value="postex_bank_receipt">Courier COD Payout</option>
                <option value="owner_investment">Owner Capital Added</option>
                <option value="other_income">Other Income</option>
              </select>
            </div>
          )}

          {mode === "income" && incomeType === "postex_bank_receipt" && postexReceivablePkr > 0 && (
            <div className="fin-callout fin-callout-brand">
              Pending courier receivable: <b>{money(postexReceivablePkr)}</b>. Recording this payout adds cash to your bank account and reduces receivable.
            </div>
          )}

          {mode === "transfer" ? (
            <>
              <div className="fin-fieldGrid">
                <div className="fin-field">
                  <label>From Account</label>
                  <select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                    <option value="">Select account</option>
                    <AccountOptions accounts={accounts} />
                  </select>
                </div>
                <div className="fin-field">
                  <label>To Account</label>
                  <select value={toAccountId} onChange={(e) => setToAccountId(e.target.value)} required>
                    <option value="">Select account</option>
                    <AccountOptions accounts={accounts} />
                  </select>
                </div>
              </div>
              {accountId && toAccountId && accountId === toAccountId && (
                <div className="fin-callout fin-callout-bad">Source and destination accounts must be different.</div>
              )}
              {fromAcc && toAcc && accountId !== toAccountId && numAmount > 0 && (
                <div className="fin-callout fin-callout-brand">
                  <b>{fromAcc.name}:</b> {money(fromAcc.balancePkr)} → <b>{money(fromAcc.balancePkr - numAmount)}</b>
                  <br />
                  <b>{toAcc.name}:</b> {money(toAcc.balancePkr)} → <b>{money(toAcc.balancePkr + numAmount)}</b>
                </div>
              )}
            </>
          ) : (
            <div className="fin-fieldGrid">
              <div className="fin-field">
                <label>Amount</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  autoFocus
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>
              <div className="fin-field">
                <label>{mode === "expense" ? "Paid From" : "Received In"}</label>
                <select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                  <option value="">Select account</option>
                  <AccountOptions accounts={accounts} />
                </select>
              </div>
            </div>
          )}

          {mode === "transfer" && (
            <div className="fin-fieldGrid">
              <div className="fin-field">
                <label>Amount</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  autoFocus
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>
              <div className="fin-field">
                <label>Date</label>
                <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          )}

          {mode === "expense" && !isWithdrawal && category === "Other" && (
            <div className="fin-field">
              <label>Custom Category</label>
              <input
                type="text"
                required
                placeholder="e.g. Studio shoot, Freelance"
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
              />
            </div>
          )}

          <div className="fin-field">
            <label>Description</label>
            <input
              type="text"
              required={mode === "expense" && !isWithdrawal}
              placeholder={
                mode === "transfer"
                  ? "Account transfer"
                  : mode === "income"
                    ? "e.g. PostEx settlement, Walk-in sale"
                    : isWithdrawal
                      ? "e.g. Owner drawing"
                      : "e.g. Packaging boxes, Meta Ads"
              }
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          {mode !== "transfer" && (
            <div className="fin-fieldGrid">
              <div className="fin-field">
                <label>{mode === "expense" ? (isWithdrawal ? "Withdrawn By" : "Vendor / Payee") : "Source"}</label>
                <input
                  type="text"
                  placeholder="Optional"
                  value={counterparty}
                  onChange={(e) => setCounterparty(e.target.value)}
                />
              </div>
              <div className="fin-field">
                <label>Date</label>
                <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          )}

          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>{mode === "income" && incomeType === "postex_bank_receipt" ? "CPR / Bank Ref *" : "Reference"}</label>
              <input
                type="text"
                required={mode === "income" && incomeType === "postex_bank_receipt"}
                placeholder="Invoice #, Bank ref"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </div>
            <div className="fin-field">
              <label>Note</label>
              <input type="text" placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={!canSubmit}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy
              ? "Saving..."
              : mode === "transfer"
                ? "Complete Transfer"
                : mode === "income"
                  ? "Save Receipt"
                  : isWithdrawal
                    ? "Save Withdrawal"
                    : "Save Expense"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ============================================================================
   2. Add Account Modal
   ============================================================================ */
export function AddAccountModal({ busy, onClose, onSubmit }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("bank");
  const [holder, setHolder] = useState("");
  const [openingBalance, setOpeningBalance] = useState("0");
  const [note, setNote] = useState("");

  return (
    <ModalShell title="Add Account" onClose={onClose} maxWidth="440px">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          await onSubmit({
            name: name.trim(),
            kind,
            holder: holder.trim(),
            openingBalance: Number(openingBalance || 0),
            note: note.trim(),
          });
        }}
      >
        <div className="fin-modalBody">
          <div className="fin-field">
            <label>Account Name</label>
            <input
              type="text"
              required
              autoFocus
              placeholder="e.g. Meezan Bank, JazzCash, Cash Drawer"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Type</label>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {ACCOUNT_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>{k.label}</option>
                ))}
              </select>
            </div>
            <div className="fin-field">
              <label>Opening Balance</label>
              <input
                type="number"
                step="0.01"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
              />
            </div>
          </div>
          <div className="fin-field">
            <label>Account Holder (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Company Treasury"
              value={holder}
              onChange={(e) => setHolder(e.target.value)}
            />
          </div>
          <div className="fin-field">
            <label>Note (Optional)</label>
            <input type="text" placeholder="IBAN last 4 digits, branch..." value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={busy || !name.trim()}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy ? "Creating..." : "Create Account"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ============================================================================
   3. Adjust / Reconcile Account Balance Modal
   ============================================================================ */
export function AdjustBalanceModal({ account, busy, onClose, onSubmit }) {
  const [mode, setMode] = useState("reconcile");
  const [targetBalance, setTargetBalance] = useState(String(Math.round(Number(account.balancePkr || 0))));
  const [openingBalance, setOpeningBalance] = useState(String(Math.round(Number(account.openingBalancePkr || 0))));
  const [holder, setHolder] = useState(account.holder || "");
  const [note, setNote] = useState("");

  const diff = Math.round((Number(targetBalance || 0) - Number(account.balancePkr || 0)) * 100) / 100;

  return (
    <ModalShell title={`Reconcile — ${account.name}`} onClose={onClose} maxWidth="460px">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (mode === "reconcile") {
            await onSubmit({
              accountId: account.id,
              mode: "reconcile",
              targetBalancePkr: Number(targetBalance || 0),
              note: note || `Reconciled ${account.name} to actual balance`,
            });
          } else {
            await onSubmit({
              accountId: account.id,
              mode: "opening",
              openingBalancePkr: Number(openingBalance || 0),
              holder,
              note: note || account.note,
            });
          }
        }}
      >
        <div className="fin-modalBody">
          <div className="fin-segmented" style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <button type="button" className={`fin-segBtn ${mode === "reconcile" ? "active" : ""}`} style={{ justifyContent: "center" }} onClick={() => setMode("reconcile")}>
              Match Actual Balance
            </button>
            <button type="button" className={`fin-segBtn ${mode === "opening" ? "active" : ""}`} style={{ justifyContent: "center" }} onClick={() => setMode("opening")}>
              Opening Balance
            </button>
          </div>

          {mode === "reconcile" ? (
            <>
              <div className="fin-fieldGrid">
                <div className="fin-field">
                  <label>Current System Balance</label>
                  <input type="text" readOnly value={money(account.balancePkr)} style={{ background: "#f8f9fc" }} />
                </div>
                <div className="fin-field">
                  <label>Actual Balance Today</label>
                  <input type="number" step="0.01" required autoFocus value={targetBalance} onChange={(e) => setTargetBalance(e.target.value)} />
                </div>
              </div>
              <div className="fin-callout">
                Adjustment entry to be posted: <b>{diff >= 0 ? `+${money(diff)}` : money(diff)}</b>
              </div>
              <div className="fin-field">
                <label>Note (Optional)</label>
                <input type="text" placeholder="e.g. Matched with bank statement" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </>
          ) : (
            <div className="fin-fieldGrid">
              <div className="fin-field">
                <label>Opening Balance</label>
                <input type="number" step="0.01" required value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
              </div>
              <div className="fin-field">
                <label>Account Holder</label>
                <input type="text" value={holder} onChange={(e) => setHolder(e.target.value)} />
              </div>
            </div>
          )}
        </div>
        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={busy}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy ? "Updating..." : "Update Balance"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ============================================================================
   4. Edit Transaction Modal
   ============================================================================ */
export function EditTransactionModal({ entry, accounts, busy, onClose, onSubmit }) {
  const [accountId, setAccountId] = useState(entry.account_id || "");
  const [title, setTitle] = useState(entry.title || "");
  const [category, setCategory] = useState(entry.category || "Other");
  const [amountPkr, setAmountPkr] = useState(String(entry.amount_pkr || ""));
  const [occurredOn, setOccurredOn] = useState(String(entry.occurred_on || "").slice(0, 10));
  const [counterparty, setCounterparty] = useState(entry.counterparty || "");
  const [reference, setReference] = useState(entry.reference || "");
  const [note, setNote] = useState(entry.note || "");

  return (
    <ModalShell title="Edit Entry" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onSubmit({
            accountId: accountId || null,
            title,
            category,
            amountPkr: Number(amountPkr || 0),
            occurredOn,
            counterparty,
            reference,
            note,
          });
        }}
      >
        <div className="fin-modalBody">
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Account</label>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                <option value="">Select account</option>
                <AccountOptions accounts={accounts} />
              </select>
            </div>
            <div className="fin-field">
              <label>Amount</label>
              <input type="number" min="0.01" step="0.01" required value={amountPkr} onChange={(e) => setAmountPkr(e.target.value)} />
            </div>
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Category</label>
              <input type="text" required value={category} onChange={(e) => setCategory(e.target.value)} />
            </div>
            <div className="fin-field">
              <label>Date</label>
              <input type="date" required value={occurredOn} onChange={(e) => setOccurredOn(e.target.value)} />
            </div>
          </div>
          <div className="fin-field">
            <label>Description</label>
            <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Counterparty</label>
              <input type="text" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} />
            </div>
            <div className="fin-field">
              <label>Reference</label>
              <input type="text" value={reference} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>
          <div className="fin-field">
            <label>Note</label>
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={busy || !accountId || !(Number(amountPkr) > 0)}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ============================================================================
   5. Void Confirm Modal
   ============================================================================ */
export function VoidConfirmModal({ entry, busy, onClose, onConfirm }) {
  return (
    <ModalShell title="Void Ledger Entry?" onClose={onClose} maxWidth="420px">
      <div className="fin-modalBody">
        <p style={{ margin: 0, fontSize: "13px", color: "#5b6478", lineHeight: 1.5 }}>
          Voiding reverses this entry&apos;s balance impact while keeping a struck-through audit record.
        </p>
        <div className="fin-callout fin-callout-bad">
          <b>{entry.title}</b>
          <div style={{ marginTop: "4px", fontWeight: 700 }}>
            {entry.cash_direction === "in" ? "+" : "−"} {money(entry.amount_pkr)} · {formatDate(entry.occurred_on)}
          </div>
        </div>
      </div>
      <div className="fin-modalFoot">
        <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="fin-btn fin-btn-danger" onClick={onConfirm} disabled={busy}>
          {busy ? <Loader2 size={14} className="fin-spin" /> : null}
          {busy ? "Voiding..." : "Void Entry"}
        </button>
      </div>
    </ModalShell>
  );
}

/* ============================================================================
   6. Supplier Bill Modal
   ============================================================================ */
export function SupplierBillModal({ accounts, busy, onClose, onSubmit }) {
  const sorted = sortFinanceAccounts(accounts);
  const [paidAmount, setPaidAmount] = useState("0");
  const [accountId, setAccountId] = useState(sorted[0]?.id || "");

  return (
    <ModalShell title="Add Supplier Bill" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          await onSubmit({
            supplier: data.get("supplier"),
            reference: data.get("reference"),
            totalPkr: Number(data.get("total") || 0),
            paid: Number(data.get("paid") || 0),
            billDate: data.get("date"),
            dueDate: data.get("dueDate"),
            note: data.get("note"),
            accountId: Number(data.get("paid") || 0) > 0 ? accountId : null,
          });
        }}
      >
        <div className="fin-modalBody">
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Supplier Name</label>
              <input name="supplier" required autoFocus placeholder="e.g. Acme Textiles" />
            </div>
            <div className="fin-field">
              <label>Invoice / Ref #</label>
              <input name="reference" placeholder="e.g. INV-849" />
            </div>
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Total Amount</label>
              <input name="total" type="number" min="1" step="0.01" required placeholder="0" />
            </div>
            <div className="fin-field">
              <label>Paid Now (Optional)</label>
              <input name="paid" type="number" min="0" step="0.01" value={paidAmount} onChange={(e) => setPaidAmount(e.target.value)} />
            </div>
          </div>
          {Number(paidAmount) > 0 && (
            <div className="fin-field">
              <label>Paid From Account</label>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                <option value="">Select account</option>
                <AccountOptions accounts={accounts} />
              </select>
            </div>
          )}
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Bill Date</label>
              <input name="date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
            </div>
            <div className="fin-field">
              <label>Due Date</label>
              <input name="dueDate" type="date" />
            </div>
          </div>
          <div className="fin-field">
            <label>Note</label>
            <input name="note" placeholder="Fabric, quantity, terms..." />
          </div>
        </div>
        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={busy}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy ? "Saving..." : "Save Bill"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ============================================================================
   7. Marketing Campaign Modal
   ============================================================================ */
export function CampaignModal({ accounts, busy, onClose, onSubmit }) {
  const sorted = sortFinanceAccounts(accounts);
  const [recordExpense, setRecordExpense] = useState(true);
  const [accountId, setAccountId] = useState(sorted[0]?.id || "");

  return (
    <ModalShell title="Log Ad Campaign" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          await onSubmit({
            name: data.get("name"),
            platform: data.get("platform"),
            spendPkr: Number(data.get("spend") || 0),
            salesPkr: Number(data.get("sales") || 0),
            customers: Number(data.get("customers") || 0),
            occurredOn: data.get("date"),
            note: data.get("note"),
            recordExpense,
            accountId: recordExpense ? accountId : null,
          });
        }}
      >
        <div className="fin-modalBody">
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Campaign Name</label>
              <input name="name" required autoFocus placeholder="e.g. Summer Meta Ads" />
            </div>
            <div className="fin-field">
              <label>Platform</label>
              <select name="platform" defaultValue="Meta Ads">
                <option>Meta Ads</option>
                <option>Instagram</option>
                <option>TikTok</option>
                <option>Google Ads</option>
                <option>Influencer / PR</option>
                <option>Other</option>
              </select>
            </div>
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>Ad Spend</label>
              <input name="spend" type="number" min="0" step="0.01" required placeholder="0" />
            </div>
            <div className="fin-field">
              <label>Attributed Sales</label>
              <input name="sales" type="number" min="0" step="0.01" defaultValue="0" />
            </div>
          </div>
          <div className="fin-fieldGrid">
            <div className="fin-field">
              <label>New Customers</label>
              <input name="customers" type="number" min="0" defaultValue="0" />
            </div>
            <div className="fin-field">
              <label>Date</label>
              <input name="date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
            </div>
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
            <input type="checkbox" checked={recordExpense} onChange={(e) => setRecordExpense(e.target.checked)} />
            Deduct ad spend from Cashbook automatically
          </label>
          {recordExpense && (
            <div className="fin-field">
              <label>Paid From Account</label>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
                <option value="">Select account</option>
                <AccountOptions accounts={accounts} />
              </select>
            </div>
          )}
          <div className="fin-field">
            <label>Note</label>
            <input name="note" placeholder="Optional" />
          </div>
        </div>
        <div className="fin-modalFoot">
          <button type="button" className="fin-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="fin-btn fin-btn-primary" disabled={busy}>
            {busy ? <Loader2 size={14} className="fin-spin" /> : null}
            {busy ? "Saving..." : "Save Campaign"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
