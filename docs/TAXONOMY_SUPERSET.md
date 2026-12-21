# Category Taxonomy — Superset Draft (Statements ∪ ExpenseTracker)

**Status:** DRAFT, nothing is implemented from this yet. Generated 2026-12-21 by comparing
`Statements/src/utils/categoryTaxonomy.ts` with `ExpenseTracker/src/constants/categories.ts`.

Goal: one taxonomy that both apps share (see "Next steps"). Markers show where the two apps differ today:

- **[S]** only in Statements  
- **[E]** only in ExpenseTracker  
- **[?]** open decision, see the Decisions table  
- no marker: identical in both apps

## Targets

| Target | Statements | ExpenseTracker | Proposal |
|---|---|---|---|
| Property | yes | no | Keep; flag `apps: ['statements']` |
| Fleet | yes | no | Keep; flag `apps: ['statements']` |
| Travel | yes | yes | Shared |
| Family | yes | yes | Shared |
| Business | yes | yes | Shared |

## Property and Fleet (Statements only)

Copy the lists unchanged from `CATEGORY_TAXONOMY` in Statements (lines 151-170). ExpenseTracker would not show them.

## Travel

| Category | Subcategories |
|---|---|
| Transportation | Flights · Trains & Buses · Rental Car · Rideshare & Taxi · Public Transit · Ferries · Parking · Refueling · ~~Cruise~~ **[?1]** |
| **Vacation** [S] **[?1]** | Cruise · Vacation Package · All-Inclusive Resort |
| Lodging | Hotel/Resort · Vacation Rental · Resort Fees |
| Food & Dining | Restaurants · Cafes & Coffee · Room Service · Groceries While Traveling · Snacks |
| Activities & Entertainment | Tours & Excursions · Attraction Tickets · Events & Shows |
| Technology | Travel Adapters & Chargers · Portable Wi-Fi & SIM Cards · Camera & Gear Rentals · Device Repairs · Travel Apps & Software |
| Shopping | Souvenirs & Gifts · Duty-Free Shopping · Local Crafts & Goods · Travel Gear & Luggage · Clothing While Traveling |
| Travel Services & Fees | Travel Insurance · Visa & Passport Fees · Baggage Fees · Currency Exchange · Travel Agent Fees |

## Family

All 13 categories are identical in both apps except:

| Category | Difference |
|---|---|
| Health & Wellness | `Refund` [S] **[?2]** |
| Shopping | `Refund/Purchase Adjustment` [S] **[?2]** |

The other categories are: Income · Personal Care · Food & Groceries · Transportation · Entertainment & Leisure ·
Education · Gifts & Donations · Family & Childcare · Subscriptions and Memberships · Personal Finance · Taxes.

## Business

All 11 shared categories are identical except:

| Category | Difference |
|---|---|
| Office & Supplies | `Furniture & Fixtures` [E] **[?3]** |
| Travel & Meals | `Lodging & Transport` [E] **[?3]** |
| **Other Business** [E] **[?3]** | Bank Charges · Miscellaneous Expense |

## Decisions needed

| # | Question | Recommendation |
|---|---|---|
| ?1 | Is `Cruise` under Transportation or under a new Vacation category? | Follow Statements (the newer layout): add Vacation, move Cruise. Existing ExpenseTracker transactions with `Transportation / Cruise` need a one-time migration or an alias. |
| ?2 | Should the credit-only `Refund` subcategories exist in ExpenseTracker? | Add them, and reuse Statements' credit-only filtering. Otherwise ExpenseTracker can't categorize imported refunds the way Statements does. |
| ?3 | Keep the ExpenseTracker-only Business entries? | Check whether any transactions use them. If so, keep them in the superset. If not, drop them. |
| ?4 | Should Property and Fleet be visible in ExpenseTracker? | No. They are entity-based there. Keep the `apps` flag. |

## Next steps (once decisions are made)

1. Extract the superset into a shared package (for example `@lv5/category-taxonomy`) holding category data and tax guidance only,
   not Statements' filtering logic.
2. Make both apps import from it and delete their local copies.
3. Keep the per-household Firestore override doc (`households/{code}/settings/taxonomy`) for custom categories.

## Deployment rule

Both apps ship the taxonomy at build time. **Any taxonomy change must be followed by a rebuild and deploy of
BOTH Statements and ExpenseTracker**, or they drift. This is true today (two copies) and after extraction (one package,
two builds).
