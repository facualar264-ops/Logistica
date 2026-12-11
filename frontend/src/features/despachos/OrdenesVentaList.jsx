import DataList from '../../components/ui/DataList'
import TextLink from '../../components/ui/TextLink'
import Badge from '../../components/ui/Badge'
import DetalleOV from './DetalleOV'
import { formatDate } from '../../utils/format'
import { urlTransaccion } from '../../utils/netsuite'

/** Variante del Badge por ID de CUSTOMLIST_RA_ESTADO_COMERCIAL_OV (mismos colores que los estados de remito). */
const VARIANTE_ESTADO_COMERCIAL = { 1: 'neutral', 2: 'warning', 3: 'success', 4: 'info' }

/** Texto de varias líneas (dirección) en una sola, sin repetir el país. */
const unaLinea = (texto) => String(texto ?? '').split('\n').map((l) => l.trim()).filter((l) => l && l !== 'Argentina').join(' · ')

const vacio = <span className="text-ns-placeholder">—</span>

/**
 * Panel "Nuevas OV" (v3): los datos que Logística necesita sin abrir la OV. Al expandir, el detalle de siempre
 * (artículos, stock y "Generar orden").
 */
export default function OrdenesVentaList({ ordenes, estadosComerciales = [], onGenerarOrden }) {
  const columns = [
    {
      key: 'link',
      label: 'Link',
      width: '56px',
      filter: false,
      csv: (o) => new URL(urlTransaccion(o.id), window.location.origin).href,
      render: (o) => <TextLink href={urlTransaccion(o.id)} target="_blank" rel="noreferrer">Ver</TextLink>,
    },
    { key: 'numero', label: 'Número', width: '72px', sortable: true, sortValue: (o) => Number(o.numero) || 0 },
    {
      key: 'estadoComercial',
      label: 'Estado comercial',
      width: 'minmax(120px, 0.9fr)',
      filterValue: (o) => estadosComerciales.find((s) => s.value === String(o.estadoComercial))?.label ?? '',
      render: (o) => {
        if (o.estadoComercial == null || o.estadoComercial === '') return vacio
        const id = String(o.estadoComercial)
        const label = estadosComerciales.find((s) => s.value === id)?.label ?? id
        return <Badge variant={VARIANTE_ESTADO_COMERCIAL[id]}>{label}</Badge>
      },
    },
    { key: 'vendedor', label: 'Vendedor', width: 'minmax(100px, 0.9fr)', sortable: true },
    { key: 'cliente', label: 'Cliente', width: 'minmax(140px, 1.3fr)', sortable: true },
    { key: 'fecha', label: 'Próxima fecha de entrega', width: '92px', sortable: true, filterValue: (o) => formatDate(o.fecha), render: (o) => formatDate(o.fecha) || vacio },
    {
      key: 'notaOV',
      label: 'Observaciones comerciales (OV)',
      width: 'minmax(140px, 1.4fr)',
      render: (o) => (o.notaOV ? <span className="line-clamp-3 whitespace-pre-line text-xs leading-snug" title={o.notaOV}>{o.notaOV}</span> : vacio),
    },
    { key: 'transporteInicial', label: 'Transportista inicial', width: 'minmax(100px, 0.9fr)', sortable: true, render: (o) => o.transporteInicial || vacio },
    { key: 'transporteFinal', label: 'Transportista final', width: 'minmax(100px, 0.9fr)', sortable: true, render: (o) => o.transporteFinal || vacio },
    {
      key: 'direccionEntrega',
      label: 'Dirección de entrega',
      width: 'minmax(170px, 1.6fr)',
      render: (o) => (o.direccionEntrega ? <span className="text-xs leading-snug" title={o.direccionEntrega}>{unaLinea(o.direccionEntrega)}</span> : vacio),
    },
    { key: 'telefono', label: 'Teléfono cliente', width: '108px', render: (o) => (o.telefono ? <span className="text-xs">{o.telefono}</span> : vacio) },
  ]

  return (
    <DataList
      columns={columns}
      rows={ordenes}
      minWidth={1300}
      filters
      exportar="Nuevas OV"
      renderExpanded={(o) => <DetalleOV orden={o} onGenerarOrden={onGenerarOrden} />}
      expandLabel="Ver detalle de la OV"
      emptyText="No hay órdenes de venta nuevas para despachar"
    />
  )
}
