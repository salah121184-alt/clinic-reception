-- Voice notes the doctor records: public bucket (WhatsApp must fetch the file by URL), random file names, doctor-only uploads.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice', 'voice', true, 16777216, array['audio/mp4','audio/aac','audio/mpeg','audio/ogg','audio/amr','audio/x-m4a','audio/m4a'])
on conflict (id) do nothing;
create policy "voice: doctor uploads" on storage.objects for insert to authenticated
  with check (bucket_id = 'voice' and public.is_doctor());
