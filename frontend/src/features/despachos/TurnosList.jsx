import { useState } from 'react'
import DataList from '../../components/ui/DataList'
import TextLink from '../../components/ui/TextLink'
import Button from '../../components/ui/Button'
import Spinner from '../../components/ui/Spinner'
import Alert from '../../components/ui/Alert'
import Input from '../../components/ui/Input'
import Field from '../../components/ui/Field'
import DetalleDespacho from './DetalleDespacho'
import { formatDate, formatNumber } from '../../utils/format'
import { urlTransaccion } from '../../utils/netsuite'
import { textareaClass } from '../../components/ui/styles'
import { apiPost } from '../../api'

const vacio = <span className="text-ns-placeholder">—</span>
/** "Orden de venta #1196" → "1196". */
const numeroOV = (d) => String(d.ovNumero ?? '').replace(/^.*#/, '')
const moneda = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 })
const formatMoneda = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? null : moneda.format(Number(n)))

/** Valores editables del turno a partir del despacho (todo como texto para los inputs). */
const turnoDe = (d) => ({
  fechaTurno: d.fechaTurno ?? '',
  horaTurno: d.horaTurno ?? '',
  factorSeguro: d.factorSeguro == null ? '' : String(d.factorSeguro),
  obsLogistica: d.obsLogistica ?? '',
})

const horaValida = (h) => !h || /^([01]\d|2[0-3]):[0-5]\d$/.test(h)
const factorValido = (f) => f === '' || (Number.isFinite(Number(f)) && Number(f) >= 0)

/**
 * Panel "Turno asignado - Pendiente de mandar solicitud a depósito" (v3): órdenes de despacho tentativas.
 * Logística carga fecha, hora, factor de seguro y observaciones; "Guardar" las deja tentativas y
 * "Enviar a depósito" las pasa a "Petición realizada a depósito" (exige fecha y hora).
 * Al expandir: observaciones de logística y el detalle del despacho (artículos editables como siempre).
 */
export default function TurnosList({ despachos, ubicaciones, onCambio }) {
  const [editados, setEditados] = useState({}) // { [id]: { fechaTurno, horaTurno, factorSeguro, obsLogistica } }
  const [enviando, setEnviando] = useState({}) // { [id]: 'guardar' | 'enviar' }
  const [error, setError] = useState(null)

  const valores = (d) => editados[d.id] ?? turnoDe(d)
  const setValor = (d, campo, valor) => setEditados((e) => ({ ...e, [d.id]: { ...valores(d), [campo]: valor } }))
  const costoSeguro = (d) => {
    const f = Number(valores(d).factorSeguro)
    const v = Number(d.valorDeclarado)
    return valores(d).factorSeguro !== '' && Number.isFinite(f) && Number.isFinite(v) && d.valorDeclarado != null ? v * f : null
  }

  const guardar = async (d, enviar) => {
    const v = valores(d)
    if (!horaValida(v.horaTurno)) return setError(`OV ${numeroOV(d)}: la hora tiene que ser HH:MM`)
    if (!factorValido(v.factorSeguro)) return setError(`OV ${numeroOV(d)}: el factor de seguro tiene que ser un número ≥ 0`)
    if (enviar && (!v.fechaTurno || !v.horaTurno)) return setError(`OV ${numeroOV(d)}: cargá la fecha y la hora del turno antes de enviar a depósito`)
    setError(null)
    setEnviando((e) => ({ ...e, [d.id]: enviar ? 'enviar' : 'guardar' }))
    try {
      await apiPost('postGuardarTurno', { despachoId: d.id, ...v, enviar })
      setEditados((e) => { const { [d.id]: _, ...resto } = e; return resto })
      onCambio?.(enviar ? `Despacho ${d.numero} enviado a depósito.` : `Turno del despacho ${d.numero} guardado.`)
    } catch (e) {
      setError(e.message)
    } finally {
      setEnviando((e) => { const { [d.id]: _, ...resto } = e; return resto })
    }
  }

  // Orden por fecha: a igual fecha, la hora más temprana primero; sin fecha al final.
  const fechaHora = (d) => (d.fechaTurno ? `${d.fechaTurno} ${d.horaTurno || '99:99'}` : null)

  const columns = [
    {
      key: 'ovNumero',
      label: 'OV - Vendedor',
      width: 'minmax(118px, 1fr)',
      sortable: true,
      sortValue: (d) => Number(numeroOV(d)) || 0,
      filterValue: (d) => `${numeroOV(d)} ${d.numero} ${d.vendedor}`,
      render: (d) => (
        <div className="flex flex-col leading-snug">
          <span>
            <TextLink href={urlTransaccion(d.ovId)} target="_blank" rel="noreferrer">{numeroOV(d)}</TextLink>
            <span className="text-ns-muted-2"> · </span>
            <TextLink href={urlTransaccion(d.id)} target="_blank" rel="noreferrer">{d.numero}</TextLink>
          </span>
          <span className="text-xs text-ns-muted-2">{d.vendedor || '—'}</span>
        </div>
      ),
    },
    {
      key: 'fechaSolicitud',
      label: 'Fecha solicitud de envío',
      width: '88px',
      sortable: true,
      filterValue: (d) => formatDate(d.fechaSolicitud),
      render: (d) => formatDate(d.fechaSolicitud) || vacio,
    },
    {
      key: 'obsOV',
      label: 'Observaciones comerciales (OV)',
      width: 'minmax(130px, 1.2fr)',
      render: (d) => (d.obsOV ? <span className="line-clamp-3 whitespace-pre-line text-xs leading-snug" title={d.obsOV}>{d.obsOV}</span> : vacio),
    },
    { key: 'cliente', label: 'Razón social', width: 'minmax(130px, 1.2fr)', sortable: true },
    { key: 'posiciones', label: 'Posiciones', width: '72px', align: 'right', sortable: true, render: (d) => (d.posiciones == null ? vacio : formatNumber(d.posiciones)) },
    { key: 'modalidad', label: 'Modalidad', width: 'minmax(90px, 0.8fr)', sortable: true, render: (d) => d.modalidad || vacio },
    { key: 'transporteInicialNombre', label: 'Transporte inicial', width: 'minmax(96px, 0.8fr)', sortable: true, render: (d) => d.transporteInicialNombre || vacio },
    {
      key: 'contacto',
      label: 'Teléfono / Correo',
      width: 'minmax(120px, 1fr)',
      filterValue: (d) => `${d.telefono} ${d.email}`,
      render: (d) => (
        <div className="flex flex-col text-xs leading-snug">
          <span>{d.telefono || '—'}</span>
          <span className="break-all text-ns-muted-2">{d.email || '—'}</span>
        </div>
      ),
    },
    { key: 'pagoEfectivo', label: 'Pago efectivo', width: '62px', sortable: true, filterValue: (d) => (d.pagoEfectivo ? 'Sí' : 'No'), render: (d) => (d.pagoEfectivo ? 'Sí' : 'No') },
    {
      key: 'fechaTurno',
      label: 'Fecha tentativa',
      width: '128px',
      sortable: true,
      sortValue: fechaHora,
      filterValue: (d) => formatDate(d.fechaTurno),
      csv: (d) => formatDate(valores(d).fechaTurno),
      render: (d) => (
        <Input type="date" aria-label="Fecha tentativa" className="w-full" value={valores(d).fechaTurno} onChange={(e) => setValor(d, 'fechaTurno', e.target.value)} />
      ),
    },
    {
      key: 'horaTurno',
      label: 'Hora',
      width: '88px',
      sortable: true,
      sortValue: (d) => d.horaTurno || null,
      csv: (d) => valores(d).horaTurno,
      render: (d) => (
        <Input type="time" aria-label="Hora" className="w-full" invalid={!horaValida(valores(d).horaTurno)} value={valores(d).horaTurno} onChange={(e) => setValor(d, 'horaTurno', e.target.value)} />
      ),
    },
    {
      key: 'factorSeguro',
      label: 'Factor de seguro',
      width: '80px',
      filter: false,
      csv: (d) => valores(d).factorSeguro,
      render: (d) => (
        <Input type="number" min="0" step="0.0001" aria-label="Factor de seguro" className="w-full" invalid={!factorValido(valores(d).factorSeguro)} value={valores(d).factorSeguro} onChange={(e) => setValor(d, 'factorSeguro', e.target.value)} />
      ),
    },
    {
      key: 'valorDeclarado',
      label: 'Valor declarado / Costo seguro',
      width: '116px',
      align: 'right',
      sortable: true,
      filter: false,
      csv: (d) => [d.valorDeclarado, costoSeguro(d)].map((n) => (n == null ? '' : String(n).replace('.', ','))).join(' / '),
      render: (d) => (
        <div className="flex flex-col text-xs leading-snug">
          <span>{formatMoneda(d.valorDeclarado) ?? '—'}</span>
          <span className="font-semibold text-ns-navy">{formatMoneda(costoSeguro(d)) ?? '—'}</span>
        </div>
      ),
    },
    {
      key: 'acciones',
      label: '',
      width: '112px',
      filter: false,
      render: (d) => (
        <div className="flex flex-col gap-1">
          <Button disabled={Boolean(enviando[d.id])} onClick={() => guardar(d, false)}>
            {enviando[d.id] === 'guardar' && <Spinner size="sm" label="Guardando" />}
            Guardar
          </Button>
          <Button variant="primary" disabled={Boolean(enviando[d.id])} onClick={() => guardar(d, true)} title="Pasa a Pasado a depósito">
            {enviando[d.id] === 'enviar' && <Spinner size="sm" tone="inverse" label="Enviando" />}
            Enviar a depósito
          </Button>
        </div>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-2">
      {error && <div className="px-3 pt-3"><Alert variant="error" onClose={() => setError(null)}>{error}</Alert></div>}
      <DataList
        columns={columns}
        rows={despachos}
        minWidth={1340}
        filters
        exportar="Coordinacion de posicion y modalidad"
        defaultSort={{ key: 'fechaTurno', dir: 'asc' }}
        expandLabel="Ver detalle del turno"
        renderExpanded={(d) => (
          <div className="flex flex-col gap-3.5">
            <Field label="Nota de logística (se guarda en la orden de despacho)">
              <textarea
                rows={2}
                aria-label="Observaciones de logística"
                value={valores(d).obsLogistica}
                onChange={(e) => setValor(d, 'obsLogistica', e.target.value)}
                className={`${textareaClass()} w-full max-w-[900px]`}
              />
            </Field>
            {d.obsOV && (
              <p className="m-0 whitespace-pre-line text-xs"><span className="font-semibold text-ns-muted">Observaciones comerciales (OV):</span> {d.obsOV}</p>
            )}
            <DetalleDespacho despacho={d} ubicaciones={ubicaciones} onGuardado={() => onCambio?.(`Despacho ${d.numero} guardado.`)} />
          </div>
        )}
        emptyText="No hay turnos tentativos pendientes de enviar a depósito"
      />
    </div>
  )
}
