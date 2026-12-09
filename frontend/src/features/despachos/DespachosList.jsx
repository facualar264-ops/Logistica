import DataList from '../../components/ui/DataList'
import TextLink from '../../components/ui/TextLink'
import DetalleDespacho from './DetalleDespacho'
import { EstadoRemitoBadge, RemitoLink } from './Remito'
import { formatDate, formatNumber } from '../../utils/format'
import { urlTransaccion } from '../../utils/netsuite'

const vacio = <span className="text-ns-placeholder">—</span>
/** "Orden de venta #1196" → "1196". */
const numeroOV = (d) => String(d.ovNumero ?? '').replace(/^.*#/, '')
const texto = (campo) => (d) => d[campo] || vacio
const largo = (campo) => (d) =>
  d[campo] ? <span className="line-clamp-3 whitespace-pre-line text-xs leading-snug" title={d[campo]}>{d[campo]}</span> : vacio

/**
 * Paneles "Petición realizada a depósito" y "Despachados" (v3): mismas columnas; Despachados suma el remito.
 * despachados: true → columna Remito.
 */
function columnas(despachados) {
  return [
    {
      key: 'ovNumero',
      label: 'OV',
      width: '84px',
      sortable: true,
      sortValue: (d) => Number(numeroOV(d)) || 0,
      render: (d) => <TextLink href={urlTransaccion(d.ovId)} target="_blank" rel="noreferrer">{numeroOV(d)}</TextLink>,
    },
    {
      key: 'numero',
      label: 'N° de comanda',
      width: '130px',
      sortable: true,
      render: (d) => <TextLink href={urlTransaccion(d.id)} target="_blank" rel="noreferrer">{d.numero}</TextLink>,
    },
    { key: 'vendedor', label: 'Vendedor', width: 'minmax(110px, 1fr)', sortable: true, render: texto('vendedor') },
    { key: 'transporteInicialNombre', label: 'Transporte inicial', width: 'minmax(110px, 1fr)', render: texto('transporteInicialNombre') },
    { key: 'transporteFinalNombre', label: 'Transporte final', width: 'minmax(110px, 1fr)', render: texto('transporteFinalNombre') },
    { key: 'cliente', label: 'Razón social', width: 'minmax(160px, 1.5fr)', sortable: true },
    { key: 'posiciones', label: 'Posiciones', width: '84px', align: 'right', render: (d) => (d.posiciones == null ? vacio : formatNumber(d.posiciones)) },
    { key: 'fechaTurno', label: 'Fecha del turno', width: '100px', sortable: true, render: (d) => formatDate(d.fechaTurno) || vacio },
    { key: 'horaTurno', label: 'Hora', width: '64px', render: texto('horaTurno') },
    { key: 'modalidad', label: 'Modalidad', width: 'minmax(110px, 1fr)', render: texto('modalidad') },
    { key: 'telefono', label: 'Teléfono', width: '120px', render: texto('telefono') },
    { key: 'obsOV', label: 'Observaciones de OV', width: 'minmax(160px, 1.3fr)', render: largo('obsOV') },
    { key: 'obsLogistica', label: 'Observaciones de logística', width: 'minmax(160px, 1.3fr)', render: largo('obsLogistica') },
    ...(despachados
      ? [{
          key: 'remito',
          label: 'Remito',
          width: '140px',
          render: (d) => <RemitoLink remito={d.remito?.numero} href={d.remito ? urlTransaccion(d.remito.id) : undefined} />,
        }]
      : []),
    { key: 'estadoRemito', label: 'Estado', width: '170px', sortable: true, render: (d) => <EstadoRemitoBadge estado={d.estadoRemito} /> },
  ]
}

export default function DespachosList({ despachos, ubicaciones, onGuardado, despachados = false }) {
  return (
    <DataList
      columns={columnas(despachados)}
      rows={despachos}
      minWidth={despachados ? 1980 : 1840}
      expandLabel="Ver detalle del despacho"
      renderExpanded={(d) => <DetalleDespacho despacho={d} ubicaciones={ubicaciones} onGuardado={onGuardado} />}
      emptyText={despachados ? 'No hay despachos despachados' : 'No hay peticiones pendientes en depósito'}
    />
  )
}
