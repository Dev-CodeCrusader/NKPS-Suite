import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Printer, RefreshCw } from 'lucide-react';
import {
  ALL_BRANCHES_ID,
  PRINT_PAPER_SIZES,
  type PrinterRecord,
} from '@nkps/shared';
import { useAuth } from '../../lib/authContext';
import { coreDb, requireSupabase } from '../../lib/supabase';
import { formatDateTime, relativeTime } from './ui';

interface AgentLite {
  id: string;
  name: string;
  branch_id: string;
  is_active: boolean;
  revoked_at: string | null;
}

interface PrinterEditForm {
  id: string;
  label: string;
  connection: 'usb' | 'network';
  colour: boolean;
  duplex: boolean;
  paperSizes: string;
  is_active: boolean;
}

function printDb() {
  return requireSupabase().schema('print');
}

export function PrintersPage() {
  const { activeBranchId, branches } = useAuth();
  const qc = useQueryClient();

  const [editForm, setEditForm] = useState<PrinterEditForm | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['print-printers', 'manage', activeBranchId],
    queryFn: async () => {
      let query = printDb()
        .from('printers')
        .select('*')
        .is('deleted_at', null)
        .order('label');
      if (activeBranchId && activeBranchId !== ALL_BRANCHES_ID) {
        query = query.eq('branch_id', activeBranchId);
      }
      const [printersRes, agentsRes] = await Promise.all([
        query,
        coreDb()
          .from('agents')
          .select('id, name, branch_id, is_active, revoked_at')
          .is('deleted_at', null)
          .order('name'),
      ]);
      if (printersRes.error) throw new Error(printersRes.error.message);
      if (agentsRes.error) throw new Error(agentsRes.error.message);
      return {
        printers: (printersRes.data ?? []) as unknown as PrinterRecord[],
        agents: (agentsRes.data ?? []) as unknown as AgentLite[],
      };
    },
    refetchInterval: 15_000,
  });

  const agentById = useMemo(() => {
    const map = new Map<string, AgentLite>();
    for (const a of data?.agents ?? []) map.set(a.id, a);
    return map;
  }, [data?.agents]);

  const saveMutation = useMutation({
    mutationFn: async (form: PrinterEditForm) => {
      const paperSizes = Array.from(
        new Set(
          form.paperSizes
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
        ),
      );
      if (paperSizes.length === 0) {
        throw new Error('Enter at least one supported paper size (for example A4, A3).');
      }
      const { error: err } = await printDb()
        .from('printers')
        .update({
          label: form.label.trim() || undefined,
          connection: form.connection,
          capabilities: {
            colour: form.colour,
            duplex: form.duplex,
            paperSizes,
          },
          is_active: form.is_active,
        })
        .eq('id', form.id);
      if (err) throw new Error(err.message);
    },
    onSuccess: async () => {
      setEditForm(null);
      setErrorMsg(null);
      setNotice('Printer settings saved.');
      await qc.invalidateQueries({ queryKey: ['print-printers'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save the printer.');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!editForm) return;
    setErrorMsg(null);
    setNotice(null);
    saveMutation.mutate(editForm);
  };

  const openEdit = (printer: PrinterRecord) => {
    setErrorMsg(null);
    setNotice(null);
    setEditForm({
      id: printer.id,
      label: printer.label,
      connection: printer.connection,
      colour: Boolean(printer.capabilities.colour),
      duplex: Boolean(printer.capabilities.duplex),
      paperSizes: (printer.capabilities.paperSizes?.length
        ? printer.capabilities.paperSizes
        : ['A4']
      ).join(', '),
      is_active: printer.is_active,
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Printers</h1>
          <p className="text-xs text-slate-500">
            Printers are discovered automatically on each branch computer. Set the label,
            connection and capabilities here because Windows cannot reliably report colour/duplex.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">
          <RefreshCw className="h-3.5 w-3.5" />
          To discover a new printer, use Agents → Sync printers
        </span>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {editForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-indigo-200 bg-white p-5 shadow-sm"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Edit printer</h2>
            <button
              type="button"
              onClick={() => setEditForm(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-700"
            >
              Close
            </button>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="printer-label">
                Display label
              </label>
              <input
                id="printer-label"
                type="text"
                value={editForm.label}
                onChange={(e) => setEditForm({ ...editForm, label: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="printer-connection">
                Connection
              </label>
              <select
                id="printer-connection"
                value={editForm.connection}
                onChange={(e) =>
                  setEditForm({
                    ...editForm,
                    connection: e.target.value as PrinterEditForm['connection'],
                  })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="usb">USB</option>
                <option value="network">Network</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700" htmlFor="printer-papers">
                Supported paper sizes (comma separated)
              </label>
              <input
                id="printer-papers"
                type="text"
                placeholder="A4, A3, Letter"
                value={editForm.paperSizes}
                onChange={(e) => setEditForm({ ...editForm, paperSizes: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {PRINT_PAPER_SIZES.map((size) => {
                  const list = editForm.paperSizes
                    .split(',')
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean);
                  const active = list.includes(size.toUpperCase());
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => {
                        const next = active
                          ? list.filter((s) => s !== size.toUpperCase())
                          : [...list, size.toUpperCase()];
                        setEditForm({
                          ...editForm,
                          paperSizes: Array.from(new Set(next)).join(', '),
                        });
                      }}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                        active
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                          : 'border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={editForm.colour}
                onChange={(e) => setEditForm({ ...editForm, colour: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300"
              />
              Supports colour printing
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={editForm.duplex}
                onChange={(e) => setEditForm({ ...editForm, duplex: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300"
              />
              Supports double-sided (duplex) printing
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={editForm.is_active}
                onChange={(e) => setEditForm({ ...editForm, is_active: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300"
              />
              Active (available in Upload & Print)
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditForm(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="rounded-lg bg-indigo-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              {saveMutation.isPending ? 'Saving…' : 'Save printer'}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          Could not load printers: {error instanceof Error ? error.message : 'error'}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <p className="p-5 text-sm text-slate-500">Loading printers…</p>
        ) : (data?.printers ?? []).length === 0 ? (
          <div className="p-6 text-sm text-slate-500">
            No printers discovered yet. Pair a branch agent on the Agents screen, then press{' '}
            <strong>Sync printers</strong>.
          </div>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Printer</th>
                <th className="px-4 py-3 font-semibold">Branch</th>
                <th className="px-4 py-3 font-semibold">Agent</th>
                <th className="px-4 py-3 font-semibold">Connection</th>
                <th className="px-4 py-3 font-semibold">Capabilities</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.printers ?? []).map((printer) => {
                const agent = printer.agent_id ? agentById.get(printer.agent_id) : null;
                const branch = branches.find((b) => b.id === printer.branch_id);
                const caps = printer.capabilities;
                return (
                  <tr key={printer.id} className="align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-start gap-2">
                        <Printer className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                        <div>
                          <p className="font-semibold text-slate-900">{printer.label}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {printer.windows_name}
                          </p>
                          {printer.windows_status && (
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              Windows status: {printer.windows_status}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{branch?.code ?? '—'}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {agent ? (
                        <>
                          <p>{agent.name}</p>
                          {(!agent.is_active || agent.revoked_at) && (
                            <p className="mt-0.5 text-[11px] text-rose-600">Agent revoked</p>
                          )}
                        </>
                      ) : (
                        <span className="text-slate-400">Unassigned</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-600">
                        {printer.connection}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {caps.colour ? (
                          <span className="rounded bg-fuchsia-50 px-1.5 py-0.5 text-[10px] font-medium text-fuchsia-700">
                            Colour
                          </span>
                        ) : (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            Mono
                          </span>
                        )}
                        {caps.duplex && (
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700">
                            Duplex
                          </span>
                        )}
                        {(caps.paperSizes?.length ? caps.paperSizes : ['A4']).map((s) => (
                          <span
                            key={s}
                            className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600"
                          >
                            {s.toUpperCase()}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            printer.is_active
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-slate-200 bg-slate-100 text-slate-500'
                          }`}
                        >
                          {printer.is_active ? 'Active' : 'Inactive'}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            printer.is_present
                              ? 'border-sky-200 bg-sky-50 text-sky-700'
                              : 'border-amber-200 bg-amber-50 text-amber-800'
                          }`}
                        >
                          {printer.is_present ? 'Detected' : 'Not detected'}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500" title={formatDateTime(printer.last_seen_at)}>
                        Last seen {relativeTime(printer.last_seen_at)}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openEdit(printer)}
                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
