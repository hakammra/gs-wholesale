const profileFields = ['business_name', 'contact_person', 'phone', 'whatsapp', 'email',
  'billing_address', 'price_tier', 'credit_allowed', 'credit_limit', 'credit_days'];

// The database assigns the customer code. Return the authoritative saved row;
// callers must not place a guessed/unsaved customer into their local cache.
export async function persistCustomer(client, customerData, newId) {
  const profile = Object.fromEntries(profileFields.filter(key => customerData[key] !== undefined)
    .map(key => [key, customerData[key]]));
  const operation = customerData.id
    ? client.from('customers').update({ ...profile, updated_at: new Date().toISOString() }).eq('id', customerData.id)
    : client.from('customers').upsert({ ...profile, id: newId,
      customer_code: customerData.customer_code?.trim() || null, is_active: true }, { onConflict: 'id' });
  const { data, error } = await operation.select('*').single();
  if (error) {
    if (error.code === '23502' && String(error.message).includes('customer_code')) {
      throw new Error('Customer numbering needs database migration 021_unique_customer_codes.sql. Run it in Wholesale Supabase, then save again.');
    }
    throw error;
  }
  if (!data?.id || !data.customer_code) throw new Error('The cloud did not confirm the saved customer. Refresh and try again.');
  return data;
}
