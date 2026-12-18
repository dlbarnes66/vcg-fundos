-- A document row grants read access to the file it points at (see docs_read on storage.objects).
-- Make sure a new row can only point at a file in the right folder, so nobody can "adopt"
-- a file they couldn't otherwise open (e.g. another investor's uploads) by adding a row for it.

-- Staff writers: only files in their own organization's folder.
drop policy if exists documents_write on documents;
create policy documents_write on documents for insert with check (
  can_write(organization_id)
  and storage_path like organization_id::text || '/%'
);

-- Accountants: only files in the organization's tax folder (where their uploads go).
drop policy if exists documents_acct_insert on documents;
create policy documents_acct_insert on documents for insert with check (
  is_accountant(organization_id) and uploaded_by = auth.uid()
  and ((category = 'tax' and visibility in ('investor', 'internal')) or (category = 'report' and visibility = 'internal'))
  and storage_path like organization_id::text || '/tax/%'
);
