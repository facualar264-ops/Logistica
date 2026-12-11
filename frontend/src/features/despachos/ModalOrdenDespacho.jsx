import { useState } from 'react'
import Modal from '../../components/ui/Modal'
import Section from '../../components/ui/Section'
import Button from '../../components/ui/Button'
import Spinner from '../../components/ui/Spinner'
import Alert from '../../components/ui/Alert'
import ArticulosDespachoTable from './ArticulosDespachoTable'
import StockUbicacionesTable from './StockUbicacionesTable'
import VentanaUbicaciones from './VentanaUbicaciones'
import ContactoCliente from './ContactoCliente'
import { InfoGeneralSection, DatosTransporteSection } from './SeccionesOrdenDespacho'
import { formInicial, payloadOrden, resumenOrden, totalPallets } from './ordenDespacho'
import { formatNumber } from '../../utils/format'
import { useDisponibleUbicaciones } from './useDisponibleUbicaciones'
import { apiPost } from '../../api'
import { textareaClass } from '../../components/ui/styles'

/**
 * Creación de una orden de despacho desde una OV.
 * articulos: los de getArticulosOrden (ya cargados en el detalle de la OV); las líneas cerradas no se muestran.
 * El disponible de cada artículo es el de la ubicación elegida (se pide al abrir el modal). La tabla de stock por
 * ubicación se abre con "Ver ubicaciones" en una ventana aparte, que se actualiza mientras se escriben las cantidades.
 * usuario: { id, nombre } del primer getOrdenes → se muestra como responsable.
 * transportistas: opciones de transporte inicial/final (de getArticulosOrden, ya cargadas en el detalle de la OV).
 */
export default function ModalOrdenDespacho({ orden, articulos = [], transportistas = [], ubicaciones = [], usuario, onClose, onCreada }) {
  // Transportes y dirección precargados desde la OV (editables). La dirección elegida en la OV se busca en la libreta
  // del cliente; si no está, el select queda vacío y el texto es la dirección de envío por defecto del cliente.
  const direcciones = orden.direcciones ?? []
  const direccionDe = (id) => transportistas.find((t) => t.value === String(id ?? ''))?.descripcion ?? ''
  const [form, setForm] = useState(() => {
    const elegida = direcciones.find((d) => d.value === orden.direccionId)
    return formInicial({
      direccionId: elegida?.value ?? '',
      direccion: elegida?.texto ?? orden.direccion,
      transporteInicial: orden.transporteInicial,
      transporteFinal: orden.transporteFinal,
      valorDeclarado: orden.valorDeclarado,
      // v3: direcciones y depósito intermedio cargados en la OV (si la OV no tiene dirección, la del transportista).
      direccionTransporteInicial: orden.direccionTransporteInicial || direccionDe(orden.transporteInicial),
      direccionTransporteFinal: orden.direccionTransporteFinal || direccionDe(orden.transporteFinal),
      depositoIntermedio: orden.depositoIntermedio,
      notaOV: orden.notaOV ?? '', // v3: la nota de la OV se puede editar acá y se guarda en la OV
    })
  })
  const [cantidades, setCantidades] = useState({})
  const [enviando, setEnviando] = useState(null) // null | 'deposito' | 'tentativo'
  const [error, setError] = useState(null)
  const [ventanaUbicaciones, setVentanaUbicaciones] = useState(null)

  // Se abre en el click: si se abriera dentro de un efecto, el navegador podría bloquearla.
  const abrirUbicaciones = () => {
    if (ventanaUbicaciones && !ventanaUbicaciones.closed) return ventanaUbicaciones.focus()
    const w = window.open('', 'ubicaciones-despacho', 'popup,width=760,height=520')
    if (!w) return setError('El navegador bloqueó la ventana de ubicaciones: permití ventanas emergentes para NetSuite.')
    setVentanaUbicaciones(w)
  }

  const setCampo = (campo, valor) => setForm((f) => ({ ...f, [campo]: valor }))
  const setCantidad = (id, valor) => setCantidades((c) => ({ ...c, [id]: valor }))

  const disponibles = useDisponibleUbicaciones({
    ovId: orden.id,
    articulos: articulos.filter((a) => !a.cerrada),
    ubicaciones,
    ubicacion: form.ubicacion,
  })

  const { valido } = resumenOrden(form, disponibles.articulos, cantidades)
  // "Completar": las cantidades vacías toman el restante de la línea; lo ya escrito no se toca.
  const completarRestante = () =>
    setCantidades((c) => {
      const nuevas = { ...c }
      for (const a of disponibles.articulos) {
        const vacia = c[a.id] === '' || c[a.id] == null
        if (vacia && a.restante > 0) nuevas[a.id] = String(a.restante)
      }
      return nuevas
    })
  // Pallets de lo que se va escribiendo (cada línea redondeada para arriba).
  const palletsADespachar = totalPallets(disponibles.articulos, (a) => cantidades[a.id])

  // etapa: 'deposito' = Generar orden (va directo a depósito); 'tentativo' = Asignar turno tentativo (panel Turno asignado).
  const handleGenerar = async (etapa) => {
    if (!valido || enviando) return
    setEnviando(etapa)
    setError(null)
    try {
      const creada = await apiPost('postGenerarOrden', { ovId: orden.id, etapa, ...payloadOrden(form, disponibles.articulos, cantidades, { turno: true }) })
      onCreada?.(creada)
    } catch (e) {
      setError(e.message)
      setEnviando(null)
    }
  }

  return (
    <Modal
      open
      onClose={enviando ? undefined : onClose}
      title="Creación orden de despacho"
      subtitle={`OV N°: ${orden.numero} · ${orden.cliente}`}
      maxWidth={1440}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
          {/* v3: pallets bien visibles. */}
          <span className="inline-flex items-baseline gap-2 rounded-[3px] border-2 border-ns-navy bg-ns-info-bg px-3 py-1 text-ns-navy">
            <span className="text-[13px] font-semibold uppercase">Pallets a despachar</span>
            <span className="text-[22px] leading-none font-bold">{formatNumber(palletsADespachar)}</span>
          </span>
          <div className="flex gap-2.5">
            <Button size="md" disabled={Boolean(enviando)} onClick={onClose}>Cancelar</Button>
            <Button size="md" disabled={!valido || Boolean(enviando)} onClick={() => handleGenerar('tentativo')}>
              {enviando === 'tentativo' && <Spinner size="sm" label="Asignando" />}
              Asignar turno tentativo
            </Button>
            <Button size="md" variant="primary" disabled={!valido || Boolean(enviando)} onClick={() => handleGenerar('deposito')}>
              {enviando === 'deposito' && <Spinner size="sm" tone="inverse" label="Generando" />}
              Generar orden
            </Button>
          </div>
        </div>
      }
    >
      {error && <Alert variant="error" onClose={() => setError(null)}>{error}</Alert>}
      {disponibles.error && (
        <Alert variant="error" onRetry={disponibles.reload}>
          No se pudo calcular el disponible por ubicación: {disponibles.error.message}
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ContactoCliente telefono={orden.telefono} email={orden.email} />
        <Button onClick={abrirUbicaciones}>Ver ubicaciones</Button>
      </div>
      {/* v3: nota de la OV editable y destacada; si se cambia, se guarda en la OV al crear la orden. */}
      <div className="rounded-[3px] border-2 border-ns-warning-border bg-ns-warning-bg px-3 py-2">
        <label htmlFor="nota-ov" className="mb-1 block text-xs font-bold text-ns-warning uppercase">
          Observaciones comerciales <span className="font-semibold normal-case">(la carga Ventas en la OV · si la cambiás se actualiza en la OV)</span>
        </label>
        <textarea
          id="nota-ov"
          rows={3}
          value={form.notaOV}
          onChange={(e) => setCampo('notaOV', e.target.value)}
          placeholder="La OV no tiene observaciones comerciales"
          className={`${textareaClass()} w-full bg-white text-[14px] font-semibold`}
        />
      </div>
      <div className="flex flex-col gap-3.5">
        <InfoGeneralSection
          form={form}
          onFieldChange={setCampo}
          ubicaciones={disponibles.ubicaciones}
          responsable={usuario?.nombre}
          turno
        />
        <DatosTransporteSection
          form={form}
          onFieldChange={setCampo}
          transportistas={transportistas}
          direcciones={direcciones}
          direccionesTransporteEditables
          direccionClienteEditable
          mostrarSeguro
          valorDeclaradoSoloLectura
        />
        <Section title="Artículos" headingLevel={3} flush>
          <ArticulosDespachoTable
            articulos={disponibles.articulos}
            cantidades={cantidades}
            onCantidadChange={setCantidad}
            mensajeSinDisponible={disponibles.mensajeSinDisponible}
            restanteDinamico
            mostrarFechaSuministro
            mostrarDescripcion
            onCompletarRestante={completarRestante}
            minWidth={1220}
          />
        </Section>
      </div>

      {ventanaUbicaciones && (
        <VentanaUbicaciones
          ventana={ventanaUbicaciones}
          titulo={`Ubicaciones · OV ${orden.numero}`}
          onCerrar={() => setVentanaUbicaciones(null)}
        >
          <h1 className="m-0 mb-1 text-[17px] font-semibold text-ns-navy">Ubicaciones · OV N°: {orden.numero}</h1>
          <p className="m-0 mb-3 text-xs text-ns-muted-2">Stock disponible por depósito</p>
          <StockUbicacionesTable
            articulos={disponibles.articulos}
            porUbicacion={disponibles.porUbicacion}
            ubicaciones={disponibles.ubicaciones}
            cantidades={cantidades}
            ubicacion={form.ubicacion}
            cargando={disponibles.cargando}
          />
        </VentanaUbicaciones>
      )}
    </Modal>
  )
}
