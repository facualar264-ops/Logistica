import { useState } from 'react'
import Modal from '../../components/ui/Modal'
import Button from '../../components/ui/Button'
import Spinner from '../../components/ui/Spinner'
import Alert from '../../components/ui/Alert'
import Field from '../../components/ui/Field'
import Input from '../../components/ui/Input'
import { textareaClass } from '../../components/ui/styles'
import { formatDate } from '../../utils/format'
import { apiPost } from '../../api'

const horaValida = (h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(h)

/**
 * Panel "Petición realizada a depósito" (v3): cambio de fecha/hora de un turno ya enviado a depósito.
 * Pide el motivo (obligatorio); se puede cancelar sin cambiar nada. El servidor agrega una línea con el cambio y el
 * motivo a la nota de logística de la orden de despacho.
 */
export default function CambioTurnoModal({ despacho, numeroOV, onClose, onGuardado }) {
  const [fecha, setFecha] = useState(despacho.fechaTurno ?? '')
  const [hora, setHora] = useState(despacho.horaTurno ?? '')
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState(null)

  const cambio = fecha !== (despacho.fechaTurno ?? '') || hora !== (despacho.horaTurno ?? '')
  const valido = cambio && fecha && horaValida(hora) && motivo.trim().length >= 5

  const confirmar = async () => {
    if (!valido || enviando) return
    setEnviando(true)
    setError(null)
    try {
      await apiPost('postGuardarTurno', { despachoId: despacho.id, fechaTurno: fecha, horaTurno: hora, motivo: motivo.trim() })
      onGuardado?.(`Turno del despacho ${despacho.numero} cambiado al ${formatDate(fecha)} ${hora}.`)
    } catch (e) {
      setError(e.message)
      setEnviando(false)
    }
  }

  return (
    <Modal
      open
      onClose={enviando ? undefined : onClose}
      closeOnBackdrop={false}
      title="Cambiar fecha y hora del turno"
      subtitle={`OV ${numeroOV} · ${despacho.numero} · ${despacho.cliente}`}
      maxWidth={560}
      footer={
        <div className="flex w-full justify-end gap-2.5">
          <Button size="md" disabled={enviando} onClick={onClose}>Cancelar (no cambiar)</Button>
          <Button size="md" variant="primary" disabled={!valido || enviando} onClick={confirmar}>
            {enviando && <Spinner size="sm" tone="inverse" label="Guardando" />}
            Confirmar cambio
          </Button>
        </div>
      }
    >
      <Alert variant="warning">
        Este pedido ya fue enviado a depósito. Contá por qué cambiás el turno: el motivo queda en la nota de logística
        de la orden. Si no hace falta cambiarlo, tocá <b>Cancelar</b>.
      </Alert>
      {error && <Alert variant="error" onClose={() => setError(null)}>{error}</Alert>}
      <p className="m-0 text-xs text-ns-muted-2">
        Turno actual: <b>{formatDate(despacho.fechaTurno) || 'sin fecha'} {despacho.horaTurno || ''}</b>
      </p>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Nueva fecha" required>
          <Input type="date" required value={fecha} onChange={(e) => setFecha(e.target.value)} />
        </Field>
        <Field label="Nueva hora" required>
          <Input type="time" required invalid={Boolean(hora) && !horaValida(hora)} value={hora} onChange={(e) => setHora(e.target.value)} />
        </Field>
      </div>
      <Field label="¿Por qué se cambia el turno?" required>
        <textarea
          rows={3}
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          placeholder="Ej.: el transporte reprogramó la carga"
          className={`${textareaClass({ required: true })} w-full`}
        />
      </Field>
      {!cambio && <p className="m-0 text-xs text-ns-muted-2">Elegí una fecha u hora distinta a la actual.</p>}
    </Modal>
  )
}
