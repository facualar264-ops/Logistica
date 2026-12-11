import { useState } from 'react'
import DataList from '../../components/ui/DataList'
import TextLink from '../../components/ui/TextLink'
import IconButton from '../../components/ui/IconButton'
import DetalleDespacho from './DetalleDespacho'
import CambioTurnoModal from './CambioTurnoModal'
import { EstadoRemitoBadge, RemitoLink } from './Remito'
import { ESTADOS_REMITO } from './estadosRemito'
import { formatDate, formatNumber } from '../../utils/format'
import { urlTransaccion } from '../../utils/netsuite'

const vacio = <span className="text-ns-placeholder">—</span>
/** "Orden de venta #1196" → "1196". */
const numeroOV = (d) => String(d.ovNumero ?? '').replace(/^.*#/, '')
const texto = (campo) => (d) => d[campo] || vacio
const largo = (campo) => (d) =>
  d[campo] ? <span className="line-clamp-3 whitespace-pre-line text-xs leading-snug" title={d[campo]}>{d[campo]}</span> : vacio
// Orden por fecha del turno: a igual fecha, la hora más temprana primero; sin fecha al final.
const fechaHora = (d) => (d.fechaTurno ? `${d.fechaTurno} ${d.horaTurno || '99:99'}` : null)

/**
 * Paneles "Pasado a depósito" y "Despachados" (v3): mismas columnas; Despachados suma el remito.
 * En "Pasado a depósito" la fecha y la hora del turno se cambian con un lápiz que abre una ventana
 * que pide el motivo (CambioTurnoModal).
 */
function columnas(despachados, onCambiarTurno) {
  return [
    {
      key: 'ovNumero',
      label: 'OV',
      width: '64px',
      sortable: true,
      sortValue: (d) => Number(numeroOV(d)) || 0,
      filterValue: numeroOV,
      render: (d) => <TextLink href={urlTransaccion(d.ovId)} target="_blank" rel="noreferrer">{numeroOV(d)}</TextLink>,
    },
    {
      key: 'numero',
      label: 'N° de comanda',
      width: '100px',
      sortable: true,
      render: (d) => <TextLink href={urlTransaccion(d.id)} target="_blank" rel="noreferrer">{d.numero}</TextLink>,
    },
    { key: 'vendedor', label: 'Vendedor', width: 'minmax(76px, 0.9fr)', sortable: true, render: texto('vendedor') },
    { key: 'transporteInicialNombre', label: 'Transporte inicial', width: 'minmax(76px, 0.9fr)', sortable: true, render: texto('transporteInicialNombre') },
    { key: 'transporteFinalNombre', label: 'Transporte final', width: 'minmax(76px, 0.9fr)', sortable: true, render: texto('transporteFinalNombre') },
    { key: 'cliente', label: 'Razón social', width: 'minmax(110px, 1.3fr)', sortable: true },
    { key: 'posiciones', label: 'Posiciones', width: '70px', align: 'right', sortable: true, render: (d) => (d.posiciones == null ? vacio : formatNumber(d.posiciones)) },
    {
      key: 'fechaTurno',
      label: 'Fecha del turno',
      width: despachados ? '84px' : '104px',
      sortable: true,
      sortValue: fechaHora,
      filterValue: (d) => formatDate(d.fechaTurno),
      render: (d) => (
        <span className="inline-flex items-center gap-1">
          {formatDate(d.fechaTurno) || vacio}
          {!despachados && (
            <IconButton label="Cambiar fecha y hora del turno" title="Cambiar fecha y hora (pide el motivo)" onClick={() => onCambiarTurno(d)}>
              <span aria-hidden="true" className="text-[13px]">✎</span>
            </IconButton>
          )}
        </span>
      ),
    },
    { key: 'horaTurno', label: 'Hora', width: '54px', sortable: true, sortValue: (d) => d.horaTurno || null, render: texto('horaTurno') },
    { key: 'modalidad', label: 'Modalidad', width: 'minmax(70px, 0.8fr)', sortable: true, render: texto('modalidad') },
    { key: 'telefono', label: 'Teléfono', width: '104px', render: (d) => (d.telefono ? <span className="text-xs">{d.telefono}</span> : vacio) },
    { key: 'obsOV', label: 'Observaciones comerciales (OV)', width: 'minmax(100px, 1.2fr)', render: largo('obsOV') },
    { key: 'obsLogistica', label: 'Nota de logística (orden de despacho)', width: 'minmax(100px, 1.2fr)', render: largo('obsLogistica') },
    ...(despachados
      ? [{
          key: 'remito',
          label: 'Remito',
          width: '116px',
          filterValue: (d) => d.remito?.numero ?? '',
          render: (d) => <RemitoLink remito={d.remito?.numero} href={d.remito ? urlTransaccion(d.remito.id) : undefined} />,
        }]
      : []),
    {
      key: 'estadoRemito',
      label: 'Estado',
      width: '120px',
      sortable: true,
      filterValue: (d) => ESTADOS_REMITO[Number(d.estadoRemito)]?.label ?? '',
      render: (d) => <EstadoRemitoBadge estado={d.estadoRemito} />,
    },
  ]
}

export default function DespachosList({ despachos, ubicaciones, onGuardado, despachados = false, onCambio }) {
  const [cambiando, setCambiando] = useState(null)
  return (
    <>
      <DataList
        columns={columnas(despachados, setCambiando)}
        rows={despachos}
        minWidth={despachados ? 1300 : 1200}
        filters
        exportar={despachados ? 'Despachados' : 'Pasado a deposito'}
        defaultSort={{ key: 'fechaTurno', dir: 'asc' }}
        expandLabel="Ver detalle del despacho"
        renderExpanded={(d) => <DetalleDespacho despacho={d} ubicaciones={ubicaciones} onGuardado={onGuardado} />}
        emptyText={despachados ? 'No hay despachos despachados' : 'No hay peticiones pendientes en depósito'}
      />
      {cambiando && (
        <CambioTurnoModal
          despacho={cambiando}
          numeroOV={numeroOV(cambiando)}
          onClose={() => setCambiando(null)}
          onGuardado={(mensaje) => {
            setCambiando(null)
            onCambio?.(mensaje)
          }}
        />
      )}
    </>
  )
}
