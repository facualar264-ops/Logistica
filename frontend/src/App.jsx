import { useMemo, useState } from 'react'
import Tabs from './components/ui/Tabs'
import Alert from './components/ui/Alert'
import AsyncContent from './components/ui/AsyncContent'
import FiltrosOrdenesVenta from './features/despachos/FiltrosOrdenesVenta'
import FiltrosDespachos from './features/despachos/FiltrosDespachos'
import OrdenesVentaList from './features/despachos/OrdenesVentaList'
import DespachosList from './features/despachos/DespachosList'
import TurnosList from './features/despachos/TurnosList'
import ModalOrdenDespacho from './features/despachos/ModalOrdenDespacho'
import { opcionesEstadoRemito } from './features/despachos/estadosRemito'
import { aplanarClientes, filtrarDespachos, filtrarOrdenes, ordenarOpciones } from './features/despachos/adaptadores'
import { apiGet } from './api'
import { useRequest } from './hooks/useRequest'
import { useDebouncedValue } from './hooks/useDebouncedValue'

// v3 (Logística TEST): 4 paneles. Las órdenes de despacho se reparten por etapa (la calcula el Suitelet).
const TABS = [
  { id: 'ov', label: 'Nuevas OV' },
  { id: 'turno', label: 'Turno asignado - Pendiente de solicitud a depósito' },
  { id: 'deposito', label: 'Petición realizada a depósito' },
  { id: 'despachado', label: 'Despachados' },
]

const FILTROS_OV_INICIALES = { producto: '', desde: '', hasta: '', cliente: '', ordenVenta: '', subsidiaria: '', estadoComercial: '' }
const FILTROS_DESPACHOS_INICIALES = { estadoRemito: '', cliente: '', ordenVenta: '', subsidiaria: '', ubicacion: '', usuario: '' }

export default function App() {
  const [tab, setTab] = useState('ov')
  const [filtrosOV, setFiltrosOV] = useState(FILTROS_OV_INICIALES)
  const [filtrosDespachos, setFiltrosDespachos] = useState(FILTROS_DESPACHOS_INICIALES)
  const [modal, setModal] = useState(null) // { orden, articulos, transportistas }
  const [aviso, setAviso] = useState(null)

  // El producto va al servidor: se espera a que deje de cambiar antes de pedir.
  const producto = useDebouncedValue(filtrosOV.producto, 400)

  const opciones = useRequest((signal) => apiGet('getOpciones', {}, signal), [])
  const ordenesReq = useRequest((signal) => apiGet('getOrdenes', { producto }, signal), [producto])
  const despachosReq = useRequest((signal) => apiGet('getDespachos', {}, signal), [], { enabled: tab !== 'ov' })

  const usuario = ordenesReq.data?.usuario
  const { ordenes, opcionesClientes, opcionesSubsidiarias, opcionesOrdenes } = useMemo(() => aplanarClientes(ordenesReq.data?.clientes), [ordenesReq.data])
  const ordenesFiltradas = useMemo(() => filtrarOrdenes(ordenes, filtrosOV), [ordenes, filtrosOV])

  const despachos = useMemo(() => despachosReq.data?.despachos ?? [], [despachosReq.data])
  const opcionesDespachos = despachosReq.data?.opciones ?? {}
  const despachosFiltrados = useMemo(
    () => filtrarDespachos(despachos, filtrosDespachos).filter((d) => d.etapa === tab),
    [despachos, filtrosDespachos, tab],
  )

  const ubicaciones = opciones.data?.ubicaciones ?? []

  const ordenCreada = (creada) => {
    setModal(null)
    setAviso([
      creada.tentativo
        ? `Turno tentativo asignado (orden ${creada.tranid}). Está en "Turno asignado".`
        : `Orden de despacho ${creada.tranid} creada y enviada a depósito.`,
      creada.avisoOV,
    ].filter(Boolean).join(' '))
    ordenesReq.reload()
    despachosReq.reload()
  }

  const turnoCambiado = (mensaje) => {
    setAviso(mensaje)
    despachosReq.reload()
  }

  const despachoGuardado = (despacho) => {
    setAviso(`Despacho ${despacho.numero} guardado.`)
    despachosReq.reload()
  }

  return (
    <div className=" bg-white font-ns text-[12px] text-ns-text 2xl:text-[13px]">
      {/* v3: pantallas de 13,6" (menos de 1536 px de ancho) usan letra y márgenes más chicos; 15,3" las de siempre. */}
      <main className="box-border flex flex-col gap-3 px-2 pt-2 pb-6 2xl:gap-4 2xl:px-4">
        <h1 className="m-0 border-b border-ns-border-strong pb-2 text-[20px] font-bold text-ns-navy">Panel de logística <span className="text-[13px] font-semibold text-ns-warning">(TEST)</span></h1>
        {aviso && <Alert variant="success" onClose={() => setAviso(null)}>{aviso}</Alert>}
        {opciones.error && (
          <Alert variant="error" onRetry={opciones.reload}>
            No se pudieron cargar los productos y ubicaciones: {opciones.error.message}
          </Alert>
        )}

        {tab === 'ov' ? (
          <FiltrosOrdenesVenta
            value={filtrosOV}
            onChange={setFiltrosOV}
            productos={opciones.data?.productos ?? []}
            clientes={opcionesClientes}
            subsidiarias={opcionesSubsidiarias}
            ordenes={opcionesOrdenes}
            estadosComerciales={opciones.data?.comercialStatus ?? []}
          />
        ) : (
          <FiltrosDespachos
            value={filtrosDespachos}
            onChange={setFiltrosDespachos}
            estadosRemito={opcionesEstadoRemito}
            clientes={ordenarOpciones(opcionesDespachos.clientes)}
            ordenesVenta={ordenarOpciones(opcionesDespachos.ordenesVenta)}
            subsidiarias={ordenarOpciones(opcionesDespachos.subsidiarias)}
            ubicaciones={ordenarOpciones(opcionesDespachos.ubicaciones)}
            usuarios={ordenarOpciones(opcionesDespachos.usuarios)}
          />
        )}

        <Tabs tabs={TABS} active={tab} onChange={setTab}>
          {tab === 'ov' ? (
            <AsyncContent loading={ordenesReq.loading} error={ordenesReq.error} onRetry={ordenesReq.reload}>
              <OrdenesVentaList
                ordenes={ordenesFiltradas}
                estadosComerciales={opciones.data?.comercialStatus ?? []}
                onGenerarOrden={(orden, articulos, transportistas) => setModal({ orden, articulos, transportistas })}
              />
            </AsyncContent>
          ) : (
            // Al recargar (ej. después de guardar un despacho) la lista queda montada: no se cierra el detalle abierto.
            <AsyncContent loading={despachosReq.loading && !despachosReq.data} error={despachosReq.error} onRetry={despachosReq.reload}>
              {tab === 'turno' ? (
                <TurnosList despachos={despachosFiltrados} ubicaciones={ubicaciones} onCambio={turnoCambiado} />
              ) : (
                <DespachosList
                  key={tab}
                  despachos={despachosFiltrados}
                  ubicaciones={ubicaciones}
                  onGuardado={despachoGuardado}
                  despachados={tab === 'despachado'}
                  onCambio={turnoCambiado}
                />
              )}
            </AsyncContent>
          )}
        </Tabs>
      </main>

      {modal && (
        <ModalOrdenDespacho
          key={modal.orden.id}
          orden={modal.orden}
          articulos={modal.articulos ?? []}
          transportistas={modal.transportistas ?? []}
          ubicaciones={ubicaciones}
          usuario={usuario}
          onClose={() => setModal(null)}
          onCreada={ordenCreada}
        />
      )}
    </div>
  )
}
