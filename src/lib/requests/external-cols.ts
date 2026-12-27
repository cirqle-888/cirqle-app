/**
 * External-safe columns: the ONLY request fields the public side ever reads.
 *
 * One list for the client page's first load (page.tsx) and for its refresh
 * (getMyRequests). They used to be two copies, and the page's copy had no
 * `priority_rank`, so the order a client had saved was not shown on a reload.
 */
export const EXTERNAL_REQUEST_COLS =
  'id, ref_no, track_token, title, description, remarks, design_plan, priority, priority_rank, due_date, is_planned, ' +
  'client_status, content_link, reference_link, deliverables_link, drive_folder_link, extra_links, created_at'
