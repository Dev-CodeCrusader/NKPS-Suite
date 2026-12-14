import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Pencil, Plus } from 'lucide-react';
import { PERMISSION_KEYS, type BranchSummary } from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb } from '../../lib/supabase';

interface BranchFormState {
  id?: string;
  name: string;
  code: string;
  address: string;
  latitude: string;
  longitude: string;
  geofence_radius_m: string;
  timezone: string;
}

const EMPTY_FORM: BranchFormState = {
  name: '',
  code: '',
  address: '',
  latitude: '',
  longitude: '',
  geofence_radius_m: '',
  timezone: 'Asia/Kolkata',
};

export function BranchesPage() {
  const { can, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const canWrite = can(PERMISSION_KEYS.CORE_BRANCHES_WRITE);

  const [form, setForm] = useState<BranchFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const { data: branches, isLoading, error } = useQuery({
    queryKey: ['admin-branches'],
    queryFn: async () => {
      const { data, error: err } = await coreDb()
        .from('branches')
        .select('*')
        .is('deleted_at', null)
        .order('name');
      if (err) throw new Error(err.message);
      return (data ?? []) as BranchSummary[];
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (state: BranchFormState) => {
      const lat = state.latitude.trim() ? Number(state.latitude) : null;
      const lng = state.longitude.trim() ? Number(state.longitude) : null;
      const radius = state.geofence_radius_m.trim() ? Number(state.geofence_radius_m) : null;

      if ((lat !== null && !Number.isFinite(lat)) || (lng !== null && !Number.isFinite(lng))) {
        throw new Error('Latitude and longitude must be valid numbers.');
      }
      if (radius !== null && (!Number.isInteger(radius) || radius <= 0)) {
        throw new Error('Geofence radius must be a positive whole number in metres.');
      }

      const payload = {
        name: state.name.trim(),
        code: state.code.trim().toUpperCase(),
        address: state.address.trim() || null,
        latitude: lat,
        longitude: lng,
        geofence_radius_m: radius,
        timezone: state.timezone.trim() || 'Asia/Kolkata',
      };

      if (state.id) {
        const { error: err } = await coreDb().from('branches').update(payload).eq('id', state.id);
        if (err) throw new Error(err.message);
      } else {
        const { error: err } = await coreDb().from('branches').insert(payload);
        if (err) throw new Error(err.message);
      }
    },
    onSuccess: async () => {
      setForm(null);
      setFormError(null);
      await qc.invalidateQueries({ queryKey: ['admin-branches'] });
      await refreshProfile();
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Could not save branch.');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (!form.name.trim() || !form.code.trim()) {
      setFormError('Branch name and code are required.');
      return;
    }
    saveMutation.mutate(form);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Branches</h1>
          <p className="text-xs text-slate-500">
            Configure branch details, geofence coordinates, radius (m), and timezone.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setForm(EMPTY_FORM);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            <Plus className="h-4 w-4" />
            Add branch
          </button>
        )}
      </div>

      {form && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-indigo-200 bg-white p-5 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            {form.id ? 'Edit branch' : 'New branch'}
          </h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Branch name</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Code</label>
              <input
                type="text"
                required
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Address</label>
              <input
                type="text"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Latitude</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 20.2961"
                value={form.latitude}
                onChange={(e) => setForm({ ...form, latitude: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Longitude</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 85.8245"
                value={form.longitude}
                onChange={(e) => setForm({ ...form, longitude: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Geofence radius (metres)
              </label>
              <input
                type="number"
                min={1}
                placeholder="e.g. 150"
                value={form.geofence_radius_m}
                onChange={(e) => setForm({ ...form, geofence_radius_m: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Timezone</label>
              <input
                type="text"
                required
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {formError && (
            <p className="mt-3 text-xs font-medium text-rose-600">{formError}</p>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="rounded-lg bg-indigo-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              {saveMutation.isPending ? 'Saving…' : 'Save branch'}
            </button>
          </div>
        </form>
      )}

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading branches…</p>
      ) : error ? (
        <p className="text-sm text-rose-600">Failed to load branches.</p>
      ) : (branches ?? []).length === 0 ? (
        <p className="text-sm text-slate-500">No branches found.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {(branches ?? []).map((b) => (
            <div
              key={b.id}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {b.code}
                  </span>
                  <h3 className="mt-1.5 text-base font-semibold text-slate-900">{b.name}</h3>
                  {b.address && <p className="mt-0.5 text-xs text-slate-500">{b.address}</p>}
                </div>
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setForm({
                        id: b.id,
                        name: b.name,
                        code: b.code,
                        address: b.address ?? '',
                        latitude: b.latitude !== null ? String(b.latitude) : '',
                        longitude: b.longitude !== null ? String(b.longitude) : '',
                        geofence_radius_m:
                          b.geofence_radius_m !== null ? String(b.geofence_radius_m) : '',
                        timezone: b.timezone,
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {b.latitude !== null && b.longitude !== null
                    ? `${b.latitude.toFixed(5)}, ${b.longitude.toFixed(5)} (${b.geofence_radius_m ?? '—'} m)`
                    : 'Geofence coordinates not set yet'}
                </span>
                <span>Timezone: {b.timezone}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
