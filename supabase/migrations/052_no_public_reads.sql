-- 052: Nothing is readable without signing in, and outside logins see neither the customer list nor the stock holders.
--
-- A sweep of every table and view with the site's public (anon) key (5 Dec 2026) found two that still returned rows:
--   budget_customers  - its policy lets everyone read the rows without a cost centre (the group customer list, 55 rows)
--   fleet_staff       - its policy lets everyone read the rows of kind 'stock' (the 16 stock holders of the IT register)
-- Both policies are meant for signed-in people. The apps never read these tables before sign-in, so the public key loses its grant.
revoke all on budget_customers, fleet_staff from anon;

do $$ declare t text; begin
  foreach t in array array['budget_customers', 'fleet_staff'] loop
    execute format('drop policy if exists external_none on %I', t);
    execute format('create policy external_none on %I as restrictive for select using (not (select fleet_is_external()))', t);
  end loop;
end $$;
