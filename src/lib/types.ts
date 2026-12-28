export type Category = 'Admin' | 'Ops Cabling' | 'Ops Admin' | 'Sales' | 'Exec'
export const CATEGORIES: Category[] = ['Admin', 'Ops Cabling', 'Ops Admin', 'Sales', 'Exec']
export type Ownership = 'owned' | 'avis' | 'other'
export type Source = 'first_auto' | 'avis' | 'insurance' | 'tracking' | 'travel_log' | 'accrual_opening' | 'fa_maintenance' | 'vodacom'
export interface MaintLine {
  id: number; import_id: number; period: string; invoice_no: string; line_id: string; order_id: string | null; cost_centre: string | null
  billing_type: string; excl: number; vat: number; total: number; order_date: string | null; completion_date: string | null; invoice_date: string | null
  supplier: string | null; reg: string | null; driver: string | null; vehicle_desc: string | null; item_desc: string | null; cost_category: string | null; description: string | null
  vehicle_id: number | null; employee_id: number | null; card_id: number | null; branch_id: number | null; category: Category | null; accrual_txn_id: number | null
}
export type LogStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'processed'

export interface Branch { id: number; code: string; name: string; aliases: string[]; active: boolean }
export interface Employee {
  id: number; emp_no: string | null; full_name: string; email: string | null; branch_id: number | null
  category: Category; manager_employee_id: number | null; manager_email: string | null; active: boolean; notes: string | null
  fuel_rate: number | null; maint_rate: number | null; vehicle_reg: string | null
}
export interface Profile {
  user_id: string; email: string; full_name: string; is_admin: boolean
  role: 'admin' | 'finance' | 'payroll' | 'manager' | 'driver' | 'external'; employee_id: number | null; must_change_password: boolean
  /** read-only access to the all-vehicle fleet dashboard (regional managers) */
  view_all?: boolean
  claims_admin?: boolean
  /** runs the IT equipment register (with fleet admins) */
  it_admin?: boolean
}
export interface Vehicle {
  id: number; registration: string; year: number | null; make: string | null; model: string | null
  branch_id: number | null; category: Category; ownership: Ownership; avis_mva: string | null
  license_expiry: string | null; lease_end: string | null; tracking_provider: string | null
  insured_value: number | null; active: boolean; notes: string | null
  /** asset number of the vehicle in the Acumatica fixed asset register (owned vehicles only) */
  far_asset_id?: string | null
  /** other registrations / labels suppliers use for this vehicle (matched on import) */
  alt_regs?: string[]
  /** how and when the vehicle left the fleet (sets active = false) */
  disposal_type: 'sold' | 'returned' | 'written_off' | null; disposal_date: string | null; disposal_note: string | null
  /** who the vehicle is allocated to (history in fleet_vehicle_drivers); null = pool / not allocated */
  driver_name: string | null; driver_since: string | null
  /** registered owner on eNaTIS (from the Motor Vehicles per Person query) */
  enatis_status: 'registered' | 'not_registered' | null; enatis_checked: string | null; enatis_note: string | null
}
export interface Card {
  id: number; fa_driver_name: string; fa_reg: string; holder_type: 'vehicle' | 'staff' | 'unallocated'
  vehicle_id: number | null; employee_id: number | null; branch_id: number | null; category: Category | null
  active: boolean; notes: string | null
  /** staff card recovered from salary (false = directors' cards stay company cost) */
  deduct: boolean
  /** usage month ('YYYY-MM') from which a deduct=false card becomes deducted */
  deduct_from: string | null
}
/** A billed registration decided not to be ours (its costs post to branch ZZZ). No row = the registration still needs a decision. */
export interface RegDecision { registration: string; decision: 'not_ours'; note: string | null; decided_by: string | null; decided_by_name: string | null; decided_at: string }
/** Effective-dated branch / category of a vehicle or person (usage month 'YYYY-MM' onward). */
export interface Allocation { id: number; vehicle_id: number | null; employee_id: number | null; branch_id: number | null; category: Category; effective_from: string; note: string | null; created_at: string }
export interface GlMap { id: number; source: string; cost_type: string; category: Category | null; gl_account: string; gl_name: string }
export interface Setting { key: string; value: string; description: string }
export interface ClaimRate { id: number; category: Category; effective_from: string; fuel_rate: number; maint_rate: number }
export interface Import {
  id: number; source: Source; period: string; provider: string | null; file_name: string | null
  row_count: number; total_amount: number; imported_at: string; notes: string | null; control_amount: number | null; control_note: string | null; control_date: string | null
}
export interface FaLine {
  id: number; import_id: number; period: string; card_id: number | null; fa_name_code: string | null; fa_code: string | null
  fa_driver_name: string | null; fa_reg: string | null; make: string | null; model: string | null
  fuel: number; oil_excl: number; oil_vat: number; repairs_excl: number; repairs_vat: number; tyres_excl: number; tyres_vat: number
  accident_excl: number; accident_vat: number; maint_excl: number; maint_vat: number; overhaul_excl: number; overhaul_vat: number
  other_excl: number; other_vat: number; toll_excl: number; toll_vat: number; expenses_excl: number; expenses_vat: number
  fees_excl: number; fees_vat: number; grand_total: number; odo_close: number | null; odo_prev: number | null
  kms: number | null; litres: number | null; consumption: number | null
}
export interface AvisLine {
  id: number; import_id: number; period: string; vehicle_id: number | null; branch_id: number | null; driver_name: string | null
  reg: string | null; mva_number: string | null; kilometers: number | null; rental_excl: number; vat: number; amount_due: number
  vat_claimable: number; total: number; cost_centre_name: string | null; vehicle_type: string | null; product: string | null
  transaction_type: string | null; make_model: string | null; transaction_date: string | null; document_no: string | null; transaction_number: string | null
}
export interface InsuranceLine {
  id: number; import_id: number; period: string; vehicle_id: number | null; branch_id: number | null; reg: string | null
  year: number | null; make: string | null; model: string | null; branch_name: string | null; tracking_unit: string | null
  retail_value: number | null; premium: number; vat: number; rate: number | null
}
export interface TrackingLine {
  id: number; import_id: number; period: string; provider: string; vehicle_id: number | null; branch_id: number | null
  invoice: string | null; invoice_date: string | null; item_code: string | null; reg: string | null; description: string | null
  quantity: number | null; amount_excl: number; vat: number; total: number; branch_name: string | null; contract_id: string | null
}
/** One dated load of Cartrack's health-report workbooks (Fleet → Tracker health) */
export interface CartrackReport { id: number; report_date: string; account: string | null; file_names: string | null; unit_count: number; loaded_by: string | null; loaded_by_name: string | null; loaded_at: string }
/** One contract on Cartrack's list; the health columns are filled on the active units. `subscription` is the monthly fee incl VAT. */
export interface CartrackUnit {
  id: number; report_id: number; reg: string; vehicle_id: number | null; vin: string | null; contract_state: string; package: string | null; subscription: number | null
  contract_start: string | null; fitment_date: string | null; health_status: string | null; battery_v: number | null; last_ignition: string | null; odometer: number | null
  insurance_broker: string | null; policy_no: string | null
}
export interface TravelLog {
  id: number; period: string; employee_id: number; vehicle_reg: string | null; branch_id: number | null; department: string | null
  opening_odo: number | null; opening_date: string | null; closing_odo: number | null; closing_date: string | null
  business_km: number; private_km: number; status: LogStatus; submitted_at: string | null; approved_by: string | null
  approved_at: string | null; manager_email: string | null; manager_comment: string | null; source: 'app' | 'import'
  source_file: string | null; created_at: string; updated_at: string
  /** one log per vehicle per month: the usual car, a second car, or a rental / replacement (fuel rate only) */
  vehicle_kind: 'own' | 'second' | 'rental'; vehicle_note: string | null
  /** reached payroll after its month was closed: paid with the next run as a late claim */
  late?: boolean
}
/** A month closed for travel logs because its payroll entries have gone to payroll. */
export interface PeriodLock { period: string; locked_at: string; locked_by: string | null; locked_by_name: string | null; note: string | null }
/** A traveller's request to reopen a closed month, with the reason. Approved = open for that person until open_until. */
export interface ReopenRequest {
  id: number; period: string; employee_id: number; reason: string; status: 'pending' | 'approved' | 'declined'
  requested_by_name: string | null; requested_at: string; decided_by_name: string | null; decided_at: string | null
  decision_note: string | null; open_until: string | null
}
export interface TravelLogLine {
  id?: number; log_id: number; line_no: number; trip_date: string | null; opening_km: number | null; closing_km: number | null
  private_km: number; business_km: number; destination: string | null; reason: string | null
}
export interface Claim {
  id: number; period: string; employee_id: number; log_id: number | null; category: Category; business_km: number
  fuel_rate: number; maint_rate: number; fuel_amount: number; maint_amount: number; total_amount: number
  status: 'pending' | 'exported' | 'paid' | 'finalised'; batch_id: number | null; created_at: string
}
export interface AccrualTxn {
  id: number; employee_id: number; txn_date: string; period: string | null; kind: 'opening' | 'accrual' | 'payout' | 'adjustment'
  amount: number; description: string | null; reference: string | null; claim_id: number | null; created_at: string
}
export interface Deduction {
  id: number; period: string; employee_id: number; card_id: number | null; fa_line_id: number | null; amount: number
  status: 'pending' | 'exported' | 'deducted'; batch_id: number | null
}
export interface Journal {
  id: number; source: string; period: string; provider: string | null; import_id: number | null
  status: 'draft' | 'exported' | 'posted'; total_debit: number; created_at: string
}
export interface JournalLine {
  id?: number; journal_id?: number; line_no: number; gl_account: string; gl_name: string; branch_code: string
  category: string | null; description: string; reference: string | null; debit: number; credit: number
  vehicle_id: number | null; employee_id: number | null; card_id: number | null
}
export interface Notification {
  id: number; kind: string; to_email: string; cc_email: string | null; subject: string; body: string
  log_id: number | null; status: 'pending' | 'sent' | 'failed'; error: string | null; created_at: string; sent_at: string | null
}

export interface VehicleQueryComment { id: number; query_id: number; author: string; author_name: string; by_admin: boolean; body: string; created_at: string }
export interface Copier {
  id: number; model: string; serial_no: string; supplier: string; location: string | null; branch_id: number | null
  contract_end: string | null; month_to_month: boolean; rental_excl: number; avg_black: number | null; avg_colour: number | null
  photo_path: string | null; photo_at: string | null; photo_by: string | null; active: boolean; disposal_note: string | null; notes: string | null
  contract_no: string | null; service_contract_no: string | null
  created_at: string; updated_at: string
}
export interface CopierInvoiceRow {
  id: number; copier_id: number | null; serial_no: string; supplier_entity: string; account_no: string | null; customer_name: string | null
  invoice_no: string; invoice_date: string | null; period: string | null; kind: 'rental' | 'service'; contract_no: string | null; model: string | null; site: string | null
  rental_excl: number; rental_for: string | null; admin_fee: number
  mono_open: number | null; mono_close: number | null; mono_qty: number | null; mono_rate: number | null; mono_charge: number | null; mono_read: string | null
  colour_open: number | null; colour_close: number | null; colour_qty: number | null; colour_rate: number | null; colour_charge: number | null
  scan_qty: number | null; scan_rate: number | null; scan_charge: number | null
  subtotal: number; vat: number; total: number; source_file: string | null
}
export interface EquipmentItem { id: number; section: string; item_no: number | null; description: string; category: string; insured_qty: number; unit_value: number | null; sum_insured: number; monthly_premium: number; serial_no: string | null; note: string | null; active: boolean }
export interface EquipmentCount { item_id: number; branch_id: number; qty: number; note?: string | null; updated_by_name: string; updated_at: string }
export interface InsuranceClaimFile { id: number; claim_id: number; path: string; file_name: string; mime: string | null; size_bytes: number | null; kind: 'photo' | 'document'; note: string | null; uploaded_by: string | null; uploaded_by_name: string; created_at: string; item_id?: number | null; /** not shown to outside logins */ internal?: boolean }
// ---------------------------------------------------------------- New vehicles (planned, on order, on the way to a branch)
export const NEW_VEHICLE_STATUSES = ['planned', 'quoted', 'ordered', 'on_its_way', 'delivered', 'branding', 'ready', 'at_branch', 'cancelled'] as const
export type NewVehicleStatus = (typeof NEW_VEHICLE_STATUSES)[number]
/** one vehicle from the day it is decided until it is handed over at the branch; a fitting or the branding left null = still to confirm */
export interface NewVehicle {
  id: number; branch_id: number | null; description: string; for_whom: string | null; replaces: string | null
  supplier: string | null; reference: string | null; monthly_rental: number | null; status: NewVehicleStatus
  needed_by: string | null; ordered_on: string | null; /** delivery time the dealer quoted, in weeks */ lead_weeks: number | null
  /** expected delivery in Johannesburg */ expected_date: string | null; delivered_on: string | null
  canopy: boolean | null; roof_rack: boolean | null; towbar: boolean | null; mine_spec: boolean | null; branding: boolean | null; extras: string | null
  branding_date: string | null; branding_booked: boolean; branded_on: string | null; branch_date: string | null; at_branch_on: string | null
  insurance_added: boolean; tracking_ordered: boolean; fuel_card_ordered: boolean
  registration: string | null; notes: string | null; updated_by_name: string; created_at: string; updated_at: string
}
/** a standard document for claims (blank form, proxy letter, company paper); internal = claims administrators only */
export interface ClaimLibraryDoc { id: number; category: string; title: string; note: string | null; path: string; file_name: string; mime: string | null; size_bytes: number | null; internal: boolean; sort: number; uploaded_by: string | null; uploaded_by_name: string; created_at: string }
/** one line of a claim's checklist: something to report, a photo, a document or a step; a file uploaded against it ticks it off */
export interface InsuranceClaimItem {
  id: number; claim_id: number; code: string; label: string; file_label: string | null; grp: 'report' | 'photos' | 'documents' | 'write_off' | 'close_out'
  kind: 'document' | 'photo' | 'action'; required: boolean; owed_by: string | null; hint: string | null; status: 'needed' | 'received' | 'na'
  note: string | null; done_on: string | null; done_by_name: string | null; sort: number
}
export interface InsuranceClaimEvent { id: number; claim_id: number; event_date: string; body: string; author_name: string; created_at: string; /** not shown to outside logins */ internal?: boolean }
export interface InsuranceClaim {
  id: number; vehicle_id: number | null; asset_desc: string | null; branch_id: number | null; incident_date: string
  incident_type: 'accident' | 'hijacking' | 'theft' | 'break_in' | 'windscreen' | 'third_party' | 'stock_in_transit' | 'equipment' | 'other'
  location: string | null; driver_name: string | null; description: string | null; police_station: string | null; police_case_no: string | null
  reported_internal: string | null; reported_insurer: string | null; insurer: string | null; policy_no: string | null; claim_no: string | null; handler: string | null; owner_name: string | null
  status: 'reported' | 'documents_outstanding' | 'registered' | 'assessment' | 'approved' | 'in_repair' | 'write_off' | 'settled' | 'not_claimed' | 'rejected' | 'withdrawn'
  outstanding: string | null; quote_amount: number | null; excess_amount: number | null; settlement_amount: number | null; closed_date: string | null; created_at: string; updated_at: string
  incident_time: string | null; damage: string | null; inspect_at: string | null; third_party: string | null; police_officer: string | null; police_report_date: string | null
  next_action_due: string | null; authorised_amount: number | null; invoice_amount: number | null; paid_date: string | null; paid_ref: string | null
  recovery_from: string | null; recovery_amount: number | null; recovery_received: number | null; insurer_reason: string | null; reported_by_name: string | null
  fleet_insurance_claim_events?: InsuranceClaimEvent[]; fleet_insurance_claim_items?: InsuranceClaimItem[]
}
export interface VehicleQuery {
  id: number; vehicle_id: number | null; copier_id: number | null; branch_id: number | null; period_from: string | null; period_to: string | null; subject: string
  status: 'open' | 'answered' | 'closed'; raised_by: string; raised_by_name: string; created_at: string; updated_at: string; closed_at: string | null
  fleet_vehicle_query_comments?: VehicleQueryComment[]
}

// ---------------------------------------------------------------- IT equipment
export interface Staff {
  id: number; kind: 'person' | 'stock'; company: string | null; emp_no: string | null; full_name: string; position: string | null; branch_code: string | null; branch_id: number | null
  email: string | null; status: 'active' | 'left'; left_period: string | null; date_term: string | null; date_emp: string | null; source: string; note: string | null; category: Category | null
}
export const IT_CATEGORIES = ['Laptop', 'Desktop', 'Screen', 'Cellphone', 'Tablet', 'Router / dongle', 'SIM card', 'Printer', 'Accessory', 'Other'] as const
export const IT_CONDITIONS = ['New Device - excellent condition', 'New Device - flaws from supplier', 'Used Device - good condition', 'Used Device - problems to be fixed', 'Used Device - unusable in current condition'] as const
export interface ItAsset {
  id: number; asset_tag: string | null; category: string; description: string; serial_no: string | null; condition: string | null; issued_on: string | null; holder_id: number
  /** day the asset was created on the register (set by the system for new devices; = issued_on for the opening load) */
  created_on?: string | null
  status: 'allocated' | 'in_stock' | 'scrapped'; scrapped_at: string | null; scrapped_by: string | null; scrap_reason: string | null; site: string | null; source: string; source_ref: string | null; note: string | null
  created_by_name: string | null; created_at: string; updated_at: string; photo_path: string | null; photo_at: string | null; photo_by: string | null; photo2_path: string | null; photo2_at: string | null; photo2_by: string | null
}
export interface ItMove { id: number; asset_id: number; action: 'added' | 'moved' | 'scrapped' | 'restored' | 'edited' | 'return_requested' | 'return_cancelled' | 'return_rejected' | 'move_proposed' | 'move_cancelled' | 'move_rejected'; from_holder: number | null; to_holder: number | null; note: string | null; by_name: string | null; at: string }
/** A request waiting for an IT equipment administrator: the holder asks to return a device, or a branch manager proposes a move to `proposed_to`. */
export interface ItReturn {
  id: number; asset_id: number; kind: 'return' | 'move'; proposed_to: number | null; requested_by: number | null; requested_by_user: string | null; requested_by_name: string | null; requested_at: string; note: string | null
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'; to_holder: number | null; decided_by: string | null; decided_at: string | null; decision_note: string | null
}
export interface CellContract {
  id: number; msisdn: string; cell_no: string | null; holder_id: number | null; subscriber_name: string | null; invoice_name: string | null; branch_id: number | null; branch_code: string | null; category: Category | null
  job_title: string | null; device_category: string | null; package_range: string | null; contract_type: string | null; device: string | null; previous_device: string | null; sim_number: string | null
  activation_date: string | null; term_date: string | null; upgrade_due: string | null; last_upgrade: string | null; avg_spend: number | null; status: 'active' | 'to_cancel' | 'cancelled' | 'unassigned'
  it_device_form: boolean | null; asset_id: number | null; note: string | null; source: string; created_at: string; updated_at: string; line_type: 'voice' | 'data'
}
export const CELL_STATUSES = ['active', 'unassigned', 'to_cancel', 'cancelled'] as const
export interface CellBillLine {
  id: number; import_id: number; period: string; msisdn: string; cell_no: string | null; contract_id: number | null; user_name: string | null; tariff: string | null; invoice: string | null; status: string | null; term_date: string | null
  subscription: number; calls: number; other: number; amount_excl: number; vat: number; total: number
}
