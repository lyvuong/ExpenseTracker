# Shared Accounts Contract (Statements <-> ExpenseTracker)

**Status:** DRAFT / documentation only, nothing is changed in code yet. Written 2026-12-21.

## How accounts are shared today

The **data** is already a single source of truth: both apps read the same Firestore collection,
`households/{code}/accounts/{accountName}`. **Statements owns it** (creates, edits, uploads statements, computes balances).
**ExpenseTracker only subscribes** (`subscribeFirestoreAccounts`, `src/services/firebase.ts`) to fill the "target account" picker for
credits and deposits in `ExpenseFormModal`.

So changing the *list of accounts* never needs a deploy of either app. What is duplicated in code is the **contract** around the data.

## What is duplicated (and can drift)

| Item | Statements | ExpenseTracker | Risk |
|---|---|---|---|
| Account document shape | `AccountSummary` (`src/types/index.ts:63`), full: counts, dates, balances, `accountCategory`, `accountSubtype` | `StatementAccount` (`src/types/index.ts:122`), subset: `accountName`, `accountCategory`, `accountSubtype`, `currentBalance` | A new field or a renamed field in Statements is silently ignored here |
| `accountCategory` values | `'bank' \| 'credit_card'` (`AccountCategory`) | same literals, inlined | Adding a third category (e.g. `loan`, `investment`) would make ExpenseTracker drop the account from both pickers |
| Category guessing for untagged legacy accounts | `guessAccountCategory`: `/card\|credit\|amex\|visa\|mastercard\|discover/i` => credit card, else bank | Inline in `ExpenseFormModal.tsx:227-229`: bank = `/checking\|savings\|bank\|deposit/i`, card = `/card\|visa\|amex\|mastercard\|discover/i`, else **in neither picker** | Same untagged account is a bank in Statements but hidden in ExpenseTracker |
| Subtype list | `ACCOUNT_SUBTYPES` (`src/utils/accountTypes.ts`): Checking, Savings, Money Market, CD, Other / Visa, Mastercard, American Express, Discover, Store Card, Gift Card, Other | None (displays whatever string is stored) | Low, display only |
| Doc ID is the identity | `accountName` field can be stale, so spread data first and then set `accountName = doc.id` | Same pattern | Must stay in sync if either changes |
| Firestore path and `getStorageTarget` | `households/{code}/accounts` | same | Path rename breaks the other app |
| Security rules | Statements `README.md` ("Firestore Security Rules") | none, shared project | A rules change affects both apps |
| Offline fallback | none | `INITIAL_ACCOUNTS` in `src/services/storage.ts:267` (hard-coded personal card/bank names) shown when the household has no cloud accounts | Stale or personal sample data can show up in the picker |

## Rules going forward

1. **Statements is the owner of the account schema.** ExpenseTracker must treat it as read-only input.
2. Any change to the account document (new/renamed field, new `accountCategory` value, path change, rules change) needs a matching
   change in the other app and a **deploy of BOTH apps**. Changing only the data (adding or removing an account) needs no deploy.
3. Keep ExpenseTracker's category detection identical to `guessAccountCategory`.

## Suggested follow-ups (not done)

- Put `AccountCategory`, `ACCOUNT_SUBTYPES`, `guessAccountCategory` and the base account doc type into the same shared package
  planned for the taxonomy (see `TAXONOMY_SUPERSET.md`), and import them in both apps.
- Replace the inline regexes in `ExpenseFormModal.tsx` with the shared `guessAccountCategory`. This also fixes the "untagged account
  appears in neither picker" gap.
- Remove or empty `INITIAL_ACCOUNTS` in ExpenseTracker so personal sample names are not a fallback.
