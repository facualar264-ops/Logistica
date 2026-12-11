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

## v4 (09/12/2026, ajustes de Logística)
- Filtros en cada columna (fila debajo de los encabezados) en los 4 paneles.
- Nuevas OV: columna "Nota de la OV (Ventas)" después de la próxima fecha de entrega.
- Formulario de la OV: la fecha es la fecha tentativa del turno; se agrega la hora; la nota es la nota de logística;
  factor de seguro (y costo); dirección del cliente editable; nota de la OV editable y destacada (se guarda en la OV);
  pallets a despachar resaltados abajo.
- Cada nota indica de dónde viene: "Nota de la OV (Ventas)" / "Nota de logística (orden de despacho)".
- Turno asignado: columna Nota de la OV, orden y filtros; orden por defecto por fecha tentativa y, a igual fecha, hora más temprana.
- Petición realizada a depósito: lápiz en la fecha para cambiar fecha y hora; abre una ventana que pide el motivo
  (se puede cancelar) y el motivo queda en la nota de logística.
- Pantallas de 13,6" (menos de 1536 px): letra 12 px y celdas más angostas; 15,3": como antes.

## v5 (11/12/2026, pase a producción)
- Menú ARGroup: esta herramienta es ahora "07. Logistica" (Herramientas), para Administrador y AR - Mánager de almacén.
  La herramienta 07 original de Fabricio pasó a Administración como "Logistica Backup" (sin cambios de código).
- "Nota de la OV (Ventas)" pasa a llamarse "Observaciones comerciales".
- Pestañas: "Turno asignado" → "Coordinación de posición y modalidad"; "Petición realizada a depósito" → "Pasado a depósito".
- Botón "Exportar CSV" en los 4 paneles: una fila por línea del panel, respetando filtros y orden;
  separador `;`, coma decimal, UTF-8 con BOM (abre bien en Excel en español).
