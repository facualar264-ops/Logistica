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
      render: (o) => <TextLink href={urlTransaccion(o.id)} target="_blank" rel="noreferrer">Ver</TextLink>,
    },
    { key: 'numero', label: 'Número', width: '84px', sortable: true },
    {
      key: 'estadoComercial',
      label: 'Estado comercial',
      width: '170px',
      render: (o) => {
        if (o.estadoComercial == null || o.estadoComercial === '') return vacio
        const id = String(o.estadoComercial)
        const label = estadosComerciales.find((s) => s.value === id)?.label ?? id
        return <Badge variant={VARIANTE_ESTADO_COMERCIAL[id]}>{label}</Badge>
      },
    },
    { key: 'vendedor', label: 'Vendedor', width: 'minmax(120px, 1fr)', sortable: true },
    { key: 'cliente', label: 'Cliente', width: 'minmax(170px, 1.6fr)', sortable: true },
    { key: 'fecha', label: 'Próxima fecha de entrega', width: '110px', sortable: true, render: (o) => formatDate(o.fecha) || vacio },
    { key: 'transporteInicial', label: 'Transportista inicial', width: 'minmax(120px, 1fr)', sortable: true, render: (o) => o.transporteInicial || vacio },
    { key: 'transporteFinal', label: 'Transportista final', width: 'minmax(120px, 1fr)', sortable: true, render: (o) => o.transporteFinal || vacio },
    {
      key: 'direccionEntrega',
      label: 'Dirección de entrega',
      width: 'minmax(220px, 2fr)',
      render: (o) => (o.direccionEntrega ? <span className="text-xs leading-snug" title={o.direccionEntrega}>{unaLinea(o.direccionEntrega)}</span> : vacio),
    },
    { key: 'telefono', label: 'Teléfono cliente', width: '130px', render: (o) => o.telefono || vacio },
  ]

  return (
    <DataList
      columns={columns}
      rows={ordenes}
      minWidth={1560}
      renderExpanded={(o) => <DetalleOV orden={o} onGenerarOrden={onGenerarOrden} />}
      expandLabel="Ver detalle de la OV"
      emptyText="No hay órdenes de venta nuevas para despachar"
    />
  )
}
