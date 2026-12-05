-- 051: Close two views that could be read without signing in, and keep outside logins out of the other apps' open tables.
--
-- fleet_v_accrual_balances and budget_statement_lines ran with their owner's rights and were granted to the public (anon) key,
-- so anybody holding the site's public key could read them. Both now run with the caller's rights (security_invoker), so the
-- row-level security of the tables underneath applies, and the public key loses its grant.
-- NOTE: "create or replace view" without "with (security_invoker = true)" silently switches this off again (that is how the
-- Budget view lost it after its migration 018). Any later replacement of these views must repeat the option.
alter view fleet_v_accrual_balances set (security_invoker = true);
alter view budget_statement_lines   set (security_invoker = true);
revoke all on fleet_v_accrual_balances, budget_statement_lines, fleet_v_it_leavers from anon;

-- Outside logins (fleet role 'external', see 050) read nothing from the tables of the other ASI apps that every signed-in
-- person may read. Restrictive policies: nobody else is affected.
do $$ declare t text; begin
  foreach t in array array['bm_kras','budget_accounts','budget_cost_centres','budget_cycles','exec_cost_centres','exec_kpis','fin_snapshot','periods','pto_items',
                           'quiz_questions','quiz_windows','roles','sales_snapshot','shared_branch_appraisers','shared_people','swp_items','swps'] loop
    execute format('drop policy if exists external_none on %I', t);
    execute format('create policy external_none on %I as restrictive for select using (not (select fleet_is_external()))', t);
  end loop;
end $$;
