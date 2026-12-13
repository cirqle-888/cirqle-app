/**
 * Permission keys — single source of truth.
 * Keep in sync with the permissions catalog seeded by migrations/001, 005, 009.
 * Use these constants in client/server code instead of raw strings.
 */
export const PERMS = {
  /** Build, copy, generate and save prompts, and download reusable skills. */
  PROMPT_STUDIO_VIEW: 'prompt_studio.view',
  /** Edit Client Cards and create, edit or delete custom prompt templates. */
  PROMPT_STUDIO_MANAGE: 'prompt_studio.manage',

  // Dashboard
  DASHBOARD_VIEW:           'dashboard.view',
  DASHBOARD_VIEW_ANALYTICS: 'dashboard.view_analytics',

  // AI Capture
  /** Use AI Capture: paste a message/email/list and have it drafted into a request, campaign or offer. Each paste is a paid AI call. */
  CAPTURE_USE: 'capture.use',

  // Reports
  /**
   * Base key: the Reports index and any report that carries no money.
   * NOT sufficient on its own for the financial reports below — those all sat
   * behind this single key, which meant granting a bookkeeper the client
   * profitability report also handed them Cirqle's burn rate, runway and every
   * employee's earnings. Split three ways so a finance role can be shaped.
   */
  REPORTS_VIEW: 'reports.view',
  /** Cirqle's OWN money: company P&L, burn rate, runway, department P&L, cost attribution. */
  REPORTS_VIEW_COMPANY_FINANCIALS: 'reports.view_company_financials',
  /** CLIENT money: profitability, department growth, billing reconciliation. */
  REPORTS_VIEW_CLIENT_FINANCIALS: 'reports.view_client_financials',
  /** PEOPLE money: earnings by role, contribution analysis, the commission what-if planner. */
  REPORTS_VIEW_PEOPLE_EARNINGS: 'reports.view_people_earnings',

  // Tasks
  TASKS_VIEW_OWN:     'tasks.view_own',
  TASKS_VIEW_ALL:     'tasks.view_all',
  /**
   * Restrict task visibility to the services assigned to the employee
   * (employee_services junction), plus tasks they personally worked on.
   * Opt-in: with neither this nor view_all, legacy behaviour (all tasks) holds.
   */
  TASKS_VIEW_BY_SERVICE: 'tasks.view_by_service',
  /**
   * Restrict task visibility to the viewer's own org unit — their department,
   * team, branch or region and everything beneath it (org_unit_members +
   * org_unit_scopes). Opt-in; see SCOPE_BY_UNIT for the cross-module version.
   */
  TASKS_VIEW_BY_UNIT: 'tasks.view_by_unit',
  TASKS_CREATE:       'tasks.create',
  // (Service Scope keys live in their own block below — see SCOPE_*.)
  TASKS_EDIT:         'tasks.edit',
  TASKS_DELETE:       'tasks.delete',
  TASKS_ASSIGN:       'tasks.assign',
  TASKS_WORKLOAD:     'tasks.workload',
  TASKS_TRASH:        'tasks.trash',
  /** See billing_amount / billing_amount_inr / loss_amount / currency / billing_mode on tasks. */
  TASKS_VIEW_PRICING: 'tasks.view_pricing',
  /**
   * See a SUMMED ₹ total for a group of tasks (e.g. a day's worth in the
   * table view), as distinct from one task's own billing amount.
   *
   * Same split as CASHBOOK_VIEW_TOTALS / BILLING_VIEW_TOTALS: every task's own
   * amount already requires tasks.view_pricing, so this is narrowly about the
   * arithmetic sum shown next to a date header, not a separate data source.
   */
  TASKS_VIEW_TOTALS: 'tasks.view_totals',

  // Contributions
  CONTRIBUTIONS_VIEW_OWN:      'contributions.view_own',
  CONTRIBUTIONS_VIEW_ALL:      'contributions.view_all',
  /**
   * The middle rung between view_own and view_all: see the contributions of
   * everyone in the viewer's own org unit — department, team, branch or region
   * — and every unit beneath it. Ignored when view_all is also held.
   */
  CONTRIBUTIONS_VIEW_UNIT:     'contributions.view_unit',
  CONTRIBUTIONS_EDIT:          'contributions.edit',
  /** See ₹ earned per contribution row in addition to score percentage. */
  CONTRIBUTIONS_VIEW_EARNINGS: 'contributions.view_earnings',
  /** See the per-task activity log + post log notes on the contribution detail. */
  CONTRIBUTIONS_VIEW_ACTIVITY: 'contributions.view_activity',

  // Employees
  EMPLOYEES_VIEW:                   'employees.view',
  EMPLOYEES_VIEW_FULL:              'employees.view_full',
  EMPLOYEES_CREATE:                 'employees.create',
  EMPLOYEES_EDIT:                   'employees.edit',
  EMPLOYEES_ARCHIVE:                'employees.archive',
  EMPLOYEES_REVIEW_CHANGE_REQUESTS: 'employees.review_change_requests',
  EMPLOYEES_REVEAL_NAMES:           'employees.reveal_names',
  /** Create / edit per-employee commission agreements (special client/service rates). */
  EMPLOYEES_MANAGE_AGREEMENTS:      'employees.manage_agreements',

  // Payroll
  PAYROLL_VIEW:         'payroll.view',
  /** Create / update / delete payroll records, advances, credits. */
  PAYROLL_EDIT:         'payroll.edit',
  /** Mark a payroll record as Paid or revert to Pending. */
  PAYROLL_MARK_PAID:    'payroll.mark_paid',
  /** See ₹ base/commission/net/advances/credits/deductions amounts on payroll rows. */
  PAYROLL_VIEW_AMOUNTS: 'payroll.view_amounts',

  // Billing — split into workflow + amounts + line pricing
  BILLING_VIEW_INVOICES:     'billing.view_invoices',
  BILLING_VIEW_QUOTATIONS:   'billing.view_quotations',
  /** Create / update / delete invoices and their line items. */
  BILLING_EDIT:              'billing.edit',
  /** Open invoices and change status (sent / paid / reviewed). */
  BILLING_VIEW_WORKFLOW:     'billing.view_workflow',
  /** See ₹ on a SINGLE invoice — its total, what is paid, what is outstanding,
   *  and the amounts that go into a client's payment reminder. */
  BILLING_VIEW_AMOUNTS:      'billing.view_amounts',
  /**
   * See ₹ AGGREGATED ACROSS INVOICES — the portfolio position: total
   * outstanding, total overdue, draft value.
   *
   * Deliberately separate from BILLING_VIEW_AMOUNTS, because the two answer
   * different questions and are wanted by different people. Someone chasing
   * payment needs each client's balance to write the reminder; that is not the
   * same as being shown what the company is owed in total. Collapsing both into
   * one grant meant a collections role could not be given the first without
   * also being given the second.
   */
  BILLING_VIEW_TOTALS:       'billing.view_totals',
  /** See per-item / per-task pricing on invoice detail. */
  BILLING_VIEW_LINE_PRICING: 'billing.view_line_pricing',

  // Cashbook
  CASHBOOK_VIEW:         'cashbook.view',
  /** Create / update / delete cashbook entries. */
  CASHBOOK_EDIT:         'cashbook.edit',
  /** See ₹ on a SINGLE entry — its own inflow/outflow amount. */
  CASHBOOK_VIEW_AMOUNTS: 'cashbook.view_amounts',
  /**
   * See ₹ AGGREGATED ACROSS ENTRIES — the Inflow/Outflow/Net/FX summary cards,
   * and the Accounts tab's balances and running/closing figures.
   *
   * Same split as BILLING_VIEW_TOTALS, for the same reason: someone entering
   * and reconciling individual transactions does not need the company's cash
   * position handed to them as a side effect of doing their job.
   */
  CASHBOOK_VIEW_TOTALS:  'cashbook.view_totals',

  // Business Partners — referral/collection-partner statements (read-only over invoices)
  PARTNERS_VIEW:   'finance.partner.view',
  PARTNERS_CREATE: 'finance.partner.create',
  PARTNERS_EDIT:   'finance.partner.edit',
  PARTNERS_EXPORT: 'finance.partner.export',

  // External Request Portal
  REQUESTS_VIEW:          'requests.view',
  REQUESTS_REVIEW:        'requests.review',
  REQUESTS_START:         'requests.start',
  REQUESTS_MANAGE:        'requests.manage',
  /**
   * A designer's own queue (the My Work board) — see requests ASSIGNED TO YOU
   * and advance them through To Do → Working → Delivered → Done.
   *
   * Deliberately not a weaker REQUESTS_MANAGE: it grants no sight of anyone
   * else's requests, and the action behind it re-checks assignment per row and
   * refuses cancel / reject / archive / reassign. Holding this does NOT imply
   * requests.view — the inbox stays closed.
   */
  REQUESTS_WORK_OWN:      'requests.work_own',
  REQUESTS_ACTIVITY_VIEW: 'requests.activity.view',
  INTAKE_LINKS_MANAGE:    'intake_links.manage',
  AGENCY_LINKS_MANAGE:    'agency_links.manage',

  // Social Media Calendar — content planner feeding the Requests inbox
  SOCIAL_VIEW:   'social.view',
  SOCIAL_MANAGE: 'social.manage',

  // Website portfolio (cirqle.work) — lives in a separate Supabase project.
  PORTFOLIO_VIEW:   'portfolio.view',
  PORTFOLIO_MANAGE: 'portfolio.manage',

  // Social Hub — connected Meta assets (Pages/Instagram), insights, publishing
  /** Connect/disconnect Meta assets (Pages, Instagram accounts) for clients. */
  SOCIAL_CONNECT:       'social.connect',
  /** View social dashboards: reach, views, engagement, content performance. */
  SOCIAL_VIEW_INSIGHTS: 'social.view_insights',
  /** Create/edit social posts and send them for approval. */
  SOCIAL_PUBLISH:       'social.publish',
  /** Approve posts and schedule/publish them to Meta. */
  SOCIAL_APPROVE:       'social.approve',
  /** Arrange creatives in the Instagram feed grid and share it for approval. */
  SOCIAL_PLAN_FEED:     'social.plan_feed',

  // Leads CRM — Meta Lead Ads land here (migration 20260812123000)
  /** Open the Leads module (list + client lead sections). */
  LEADS_VIEW:   'leads.view',
  /** Create/edit/assign leads, change status, configure automation rules. */
  LEADS_MANAGE: 'leads.manage',

  // Shop orders — retail orders for Cirqle's own product brands (Memoura).
  // Buyers are the public, not clients; the rows hold their name, phone and address.
  ORDERS_VIEW:   'orders.view',
  ORDERS_MANAGE: 'orders.manage',

  // Field Marketing — door-to-door territory map + visits (migration 20260821120000)
  /** Open the Field Marketing module: territory map, place list, visit history. */
  FIELD_VIEW:   'field.view',
  /** Add/edit places, log visits, change status, assign reps, manage territories, convert. */
  FIELD_MANAGE: 'field.manage',

  // Packages — a committed bundle of work: one agreed price, a list of what's
  // included, and a bulk invoice line. Replaces the retired Client Agreements
  // module (migration 20260814110000).
  /** Open the Packages module: what's committed, delivered and still owed. */
  PACKAGES_VIEW:   'packages.view',
  /**
   * See the MONEY on a package: its agreed price, the overage rate, and the
   * billing amounts on its linked tasks.
   *
   * Split out so "what did the client commit to, and how much is delivered"
   * can be answered without exposing what they pay — a coordinator chasing
   * coverage needs the counts, not the fee. Without this key the page still
   * renders in full; the figures are stripped SERVER-SIDE and never reach the
   * browser.
   */
  PACKAGES_VIEW_PRICING: 'packages.view_pricing',
  /** Create/edit/close packages and set their price and extra-work rate. */
  PACKAGES_MANAGE: 'packages.manage',

  // Quote Planner (migration 20260913060000). Pricing a proposal shows the
  // employee pool and what each person would earn from it, so viewing is
  // treated as a money permission — see FINANCIAL_READ_PERMS below.
  /** Open a quote plan and see its totals, earnings split and margin. */
  QUOTE_PLANNER_VIEW:   'quote_planner.view',
  /** Create and edit quote plans, their lines, shares, ratings and costs. */
  QUOTE_PLANNER_MANAGE: 'quote_planner.manage',

  // Credit card reconciliation (migration 20260915100000). A card statement is
  // the company's own spending, line by line, so viewing is a money permission
  // — see FINANCIAL_READ_PERMS below.
  /** Open a card's statements and see how a billing cycle reconciles. */
  CARD_RECONCILIATION_VIEW:   'card_reconciliation.view',
  /** Import a statement, match its lines to entries, and close a cycle. */
  CARD_RECONCILIATION_MANAGE: 'card_reconciliation.manage',

  // Bank reconciliation (migration 20260922100000). A bank statement is every
  // rupee that moved through the company, line by line, so viewing is a money
  // permission — see FINANCIAL_READ_PERMS below.
  /** Open a bank statement and see how it reconciles against the cash book. */
  BANK_RECONCILIATION_VIEW:   'bank_reconciliation.view',
  /** Import a statement, match its lines to entries, and close a period. */
  BANK_RECONCILIATION_MANAGE: 'bank_reconciliation.manage',

  // Marketing asset ownership (migration 20260814140000). Assigning an asset
  // moves reporting, leads and billing between parties, so it is its own key
  // rather than riding on social.manage.
  /** Change which client owns a Page, IG account, ad account or lead form. */
  ASSETS_ASSIGN:      'assets.assign',
  /** See Cirqle's own accounts and internal marketing performance. */
  ASSETS_VIEW_CIRQLE: 'assets.view_cirqle',

  // Service Scope — cross-module restriction (see src/lib/scope/service-scope.ts).
  // Dimension-qualified names so a future scope.by_branch sits beside these.
  /**
   * RESTRICTION: the holder only sees the services assigned to them
   * (employee_services) and only the clients who buy those services.
   * Since 2026-11-27 this is also what a designation WITHOUT any scope key
   * gets: reach is explicit, so office designations need SCOPE_VIEW_ALL.
   */
  SCOPE_BY_SERVICE: 'scope.by_service',
  /**
   * RESTRICTION: the holder only sees their own org unit — the department,
   * team, branch or region they are a member of, plus every unit beneath it,
   * and the clients/services those units are mapped to. The cross-module form
   * of TASKS_VIEW_BY_UNIT / CONTRIBUTIONS_VIEW_UNIT.
   */
  SCOPE_BY_UNIT:    'scope.by_unit',
  /** Explicit escape hatch: overrides SCOPE_BY_SERVICE / SCOPE_BY_UNIT and shows everything. */
  SCOPE_VIEW_ALL:   'scope.view_all',
  /**
   * RESTRICTION: own work only. The holder's menu is cut to the pages their
   * other permissions open (Approvals, My Planner and Apps Directory, open to
   * everyone else, are hidden), and in chat they cannot start a direct message
   * or a new group: they talk only in the chats they are added to.
   */
  SCOPE_OWN_WORK_ONLY: 'scope.own_work_only',

  // Advertising — paid-ads campaign management module
  ADVERTISING_VIEW:            'advertising.view',
  ADVERTISING_CREATE:          'advertising.create',
  ADVERTISING_EDIT:            'advertising.edit',
  ADVERTISING_DELETE:          'advertising.delete',
  /** Set the ad spend budget + agency service charge, and sync invoices. */
  ADVERTISING_MANAGE_BUDGET:   'advertising.manage_budget',
  /**
   * SEE the wallet layer: client/company wallet balances, credited top-ups
   * and transaction history. Campaign ALLOCATIONS are deliberately NOT behind
   * this key — an allocation is the campaign's working budget and every
   * advertising.view holder sees it. Stripped SERVER-SIDE without the key.
   * manage_budget and admin imply it.
   */
  ADVERTISING_VIEW_FINANCIALS: 'advertising.view_financials',
  /**
   * SEE what the agency bills the client: service charge type/value/%,
   * computed billing, task billing amounts, invoices and service rate cards.
   * Separate from view_financials so a wallet-watcher need not see margins
   * and a campaign handler sees neither. Stripped SERVER-SIDE without the
   * key. manage_budget and admin imply it.
   */
  ADVERTISING_VIEW_BILLING:    'advertising.view_billing',
  /** Add / edit daily performance entries for assigned campaigns. */
  ADVERTISING_ENTER_METRICS:   'advertising.enter_metrics',
  /** Approve daily metrics submitted by media buyers. */
  ADVERTISING_APPROVE_METRICS: 'advertising.approve_metrics',
  ADVERTISING_VIEW_REPORTS:    'advertising.view_reports',
  
  // Advertising - Enterprise ERP Permissions
  ADVERTISING_MANAGE_PROVIDERS:'advertising.manage_providers',
  ADVERTISING_MANAGE_OAUTH:    'advertising.manage_oauth',
  ADVERTISING_MAP_CAMPAIGNS:   'advertising.map_campaigns',
  ADVERTISING_MANUAL_SYNC:     'advertising.manual_sync',
  ADVERTISING_MANAGE_SETTINGS: 'advertising.manage_settings',
  ADVERTISING_VIEW_AI:         'advertising.view_ai',
  ADVERTISING_MANAGE_AI:       'advertising.manage_ai',
  ADVERTISING_RUN_AI:          'advertising.run_ai',
  ADVERTISING_VIEW_FORECASTS:  'advertising.view_forecasts',

  // Offer Flyer — offer lists are prepared in Offer Studio (a separate app) since
  // Oct 2026; the in-app Offer Prepare workspace was retired. The key is kept
  // for what it still gates: the offer-flyer product catalog.
  /** Review and manage the offer-flyer product catalog (/dashboard/catalog). */
  OFFER_PREPARE: 'offer.prepare',

  // Product Catalog — staff review of client-submitted products
  /** Approve / reject products submitted by clients through their product library link. */
  CATALOG_REVIEW_SUBMISSIONS: 'catalog.review_submissions',

  // Clients / Services — granular "add" perms (separate from settings.access)
  /** Open the Clients module (list + per-client dashboard). Admins bypass pre-migration. */
  CLIENTS_VIEW:    'clients.view',
  /** Create new clients (e.g. + Add client in the task form). */
  CLIENTS_CREATE:  'clients.create',
  /**
   * Edit existing clients — details, service pricing, archive / restore —
   * without the rest of Settings. Before this, editing a client needed
   * settings.access, which also opens designations, company settings and more.
   */
  CLIENTS_EDIT:    'clients.edit',
  /**
   * Add a prospect as a DRAFT (trial) client — full details, usable for
   * requests, plans and tasks, never invoiced until someone with
   * clients.create / settings.access approves it.
   */
  CLIENTS_CREATE_DRAFT: 'clients.create_draft',
  /** See a client's Logins card: platforms and usernames. Never passwords. */
  CLIENTS_LOGINS_VIEW:   'clients.logins_view',
  /** Add, edit and delete a client's logins. Can type a new password, cannot read a saved one. */
  CLIENTS_LOGINS_MANAGE: 'clients.logins_manage',
  /** Reveal and copy saved passwords and secret notes. Every reveal is recorded. */
  CLIENTS_LOGINS_REVEAL: 'clients.logins_reveal',
  /** Create new services (e.g. + Add service in the task form). */
  SERVICES_CREATE: 'services.create',

  // Settings
  SETTINGS_ACCESS:              'settings.access',
  SETTINGS_MANAGE_DESIGNATIONS: 'settings.manage_designations',
  SETTINGS_MANAGE_COMPANY:      'settings.manage_company',
  /** Departments, teams, branches, regions, client groups + their managers,
   *  members and revenue scopes (migration 20260807100000). */
  SETTINGS_MANAGE_ORG:          'settings.manage_org',

  // Ownership Platform — the second earning stream, alongside contributions.
  /** Create/edit ownership programs and rules (revenue share, profit share,
   *  incentives, bonuses). Exposes company profit and everyone's share. */
  PAYROLL_MANAGE_OWNERSHIP:     'payroll.manage_ownership',

  // Profit Sharing (migration 20261022100000) — Admin only in this release:
  // every page and action also requires isAdmin, so granting these to another
  // designation by mistake still opens nothing.
  /** See company cash profit, capital, entitlements and device valuations. */
  PROFIT_SHARING_VIEW:          'profit_sharing.view',
  /** Record investors, capital, reviews, devices and draft periods. */
  PROFIT_SHARING_MANAGE:        'profit_sharing.manage',
  /** Approve capital and agreements, confirm periods and valuations, settle, waive, change settings. */
  PROFIT_SHARING_APPROVE:       'profit_sharing.approve',

  // Recruitment / Careers module
  RECRUITMENT_VIEW:      'recruitment.view',
  RECRUITMENT_EDIT:      'recruitment.edit',
  RECRUITMENT_DELETE:    'recruitment.delete',
  RECRUITMENT_ADMIN:     'recruitment.admin',

  // Performance Scorecards (migration 028)
  /** Open the Performance page, score employees/applicants, edit criteria and apply ratings. */
  PERFORMANCE_MANAGE:    'performance.manage',
} as const

export type PermKey = typeof PERMS[keyof typeof PERMS]

/**
 * Who may record that a client's money arrived.
 *
 * Recording a payment is a COLLECTIONS act, not an edit: it changes nothing
 * about what was billed, it records that the money came in and moves the
 * invoice toward paid. The follow-ups screen has always treated it that way
 * and accepted either key; the invoices screen demanded billing.edit alone.
 *
 * So the same person could record the same payment against the same invoice
 * from one screen and be told "Permission denied." on another — which is not a
 * policy, because the stricter gate protected nothing that the looser one two
 * clicks away did not already allow. One list, used by both, so they cannot
 * drift apart again.
 */
export const RECORD_PAYMENT_PERMS = [
  PERMS.BILLING_EDIT,
  PERMS.BILLING_VIEW_WORKFLOW,
] as const

/**
 * Convenience: every "view amounts/earnings/pricing" perm that, when missing,
 * means the relevant ₹ fields must be stripped server-side before the data
 * reaches the client JS state.
 */
export const FINANCIAL_VISIBILITY_PERMS = [
  PERMS.TASKS_VIEW_PRICING,
  PERMS.TASKS_VIEW_TOTALS,
  PERMS.CONTRIBUTIONS_VIEW_EARNINGS,
  PERMS.PAYROLL_VIEW_AMOUNTS,
  PERMS.BILLING_VIEW_AMOUNTS,
  PERMS.BILLING_VIEW_TOTALS,
  PERMS.BILLING_VIEW_LINE_PRICING,
  PERMS.CASHBOOK_VIEW_AMOUNTS,
  PERMS.CASHBOOK_VIEW_TOTALS,
] as const

/**
 * CRITICAL permissions — grants that expose confidential money or personal
 * data (client pricing, per-employee earnings & performance, salaries, agency
 * margins, private names) or that can grant further access. The designations
 * editor shows a red "Critical" badge on these and asks for confirmation
 * before enabling one, and the employee form warns when the chosen
 * designation carries any — so a mis-assigned role (the "gave a client-success
 * exec the Reviewer role and leaked pricing" incident) is caught at a glance.
 *
 * PURELY ADVISORY: membership here changes labeling only, never enforcement.
 */
export const CRITICAL_PERMS: ReadonlySet<string> = new Set<string>([
  // Client pricing & billing amounts
  PERMS.TASKS_VIEW_PRICING,
  PERMS.BILLING_VIEW_AMOUNTS,
  PERMS.BILLING_VIEW_LINE_PRICING,
  // A package's whole point is its agreed price, so there is no field-level
  // split here — seeing the page means seeing what the client pays.
  PERMS.PACKAGES_VIEW,
  // A quote plan shows the pool and per-employee earnings it implies. Seeing
  // the page is seeing what colleagues would be paid.
  PERMS.QUOTE_PLANNER_VIEW,
  // A card statement is a line-by-line list of what the company spent, which
  // is the cashbook's amounts by another route.
  PERMS.CARD_RECONCILIATION_VIEW,
  // A bank statement is the same exposure and then some: every receipt and
  // payment, with the running balance beside it.
  PERMS.BANK_RECONCILIATION_VIEW,
  PERMS.CASHBOOK_VIEW_AMOUNTS,
  // The bank's actual cash position — company-sensitive the same way a single
  // entry's amount is, just aggregated.
  PERMS.CASHBOOK_VIEW_TOTALS,
  // Report money layers — the company's own P&L and everyone's earnings are at
  // least as sensitive as the figures they aggregate.
  PERMS.REPORTS_VIEW_COMPANY_FINANCIALS,
  PERMS.REPORTS_VIEW_PEOPLE_EARNINGS,
  // Advertising money layers (migration 027)
  PERMS.ADVERTISING_VIEW_FINANCIALS,
  PERMS.ADVERTISING_VIEW_BILLING,
  PERMS.ADVERTISING_MANAGE_BUDGET,
  // Per-employee earnings & performance
  PERMS.CONTRIBUTIONS_VIEW_EARNINGS,
  PERMS.CONTRIBUTIONS_VIEW_ALL,
  // Narrower than view_all, but still other people's performance data.
  PERMS.CONTRIBUTIONS_VIEW_UNIT,
  // Salaries
  PERMS.PAYROLL_VIEW_AMOUNTS,
  PERMS.PAYROLL_EDIT,
  // Ownership: sets what everyone earns from company revenue and profit, and
  // exposes the profit figure itself.
  PERMS.PAYROLL_MANAGE_OWNERSHIP,
  // Profit sharing: company profit, every investor's capital and share.
  PERMS.PROFIT_SHARING_VIEW,
  PERMS.PROFIT_SHARING_MANAGE,
  PERMS.PROFIT_SHARING_APPROVE,
  // Shop buyers' names, phones and home addresses, and what they paid.
  PERMS.ORDERS_VIEW,
  // Personal data (names are private by design; full profiles include them)
  PERMS.EMPLOYEES_REVEAL_NAMES,
  PERMS.EMPLOYEES_VIEW_FULL,
  // Power to grant everything above
  PERMS.SETTINGS_MANAGE_DESIGNATIONS,
])
