# Logística TEST (copia del panel de Fabricio)

Copia del front de `FQuinterosAR/Logistica-Net` (carpeta frontend) con los cambios pedidos por Logística (09/12/2026).
El repo y el código de Fabricio no se tocaron.

En NetSuite:
- Script 2604 "Logística TEST (despacho suitelet v2)": `SuiteScripts/Suitelet logistica/despachoSuitelet_v2.js` (copia en `backend/`).
- Front: `SuiteScripts/Suitelet logistica/index_test.html` (= `frontend/dist/index.html`). React se carga desde jsDelivr (import map en `frontend/index.html`).

Cambios:
- 4 pestañas: Nuevas OV / Turno asignado - Pendiente de solicitud a depósito / Petición realizada a depósito / Despachados.
- Nuevas OV: link, número, estado comercial, vendedor, cliente, próxima fecha de entrega, transportista inicial/final, dirección de entrega, teléfono.
- Modal: botones "Asignar turno tentativo" y "Generar orden"; transportes y direcciones salen de la OV y se pueden editar (se guardan también en la OV).
- Turno asignado: fecha, hora, factor de seguro (costo = valor declarado × factor), observaciones de logística; "Guardar" y "Enviar a depósito".
- Petición a depósito / Despachados: OV, N° de comanda, vendedor, transportes, razón social, posiciones, fecha y hora del turno, modalidad, teléfono, observaciones, estado (y remito en Despachados).

Campos nuevos: OV `custbody_ar_modalidad_transp`, `custbody_ar_pago_efectivo`; orden de despacho `custbody_ar_estado_logistica`
(1 Turno tentativo, 2 Petición a depósito; vacío = 2), `custbody_ar_fecha_turno`, `custbody_ar_hora_turno`, `custbody_ar_factor_seguro`, `custbody_ar_obs_logistica`.

Build: `cd frontend && npm ci && npm run build`.
