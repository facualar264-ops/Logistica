/**
 * @NApiVersion 2.1
 * @NScriptType Suitelet
 * @NAmdConfig /SuiteScripts/configuration.json
 *
 * Suitelet de despachos: sirve la app de React (GET sin endpoint) y expone los endpoints
 * que la alimentan. Se elige el endpoint con el query param ?endpoint=...
 * Todas las respuestas JSON tienen la forma { ok: true, data } o { ok: false, error }.
 *
 * v2 (04/12/2026, Facundo): 
 *  - "Órdenes de venta a despachar" y el filtro Producto muestran solo OV con alguna línea de artículo de stock
 *    con cantidad pendiente real (restante − lo que ya está en órdenes de despacho sin remito), igual que el detalle.
 *  - Stock y reservado calculados solo para los artículos de la OV abierta (antes: todos los artículos).
 *  - Dirección de envío de la OV por SuiteQL (transactionShippingAddress) en lugar de cargar la OV entera.
 *  - Validación al crear/guardar despacho con una consulta liviana (sin stock).
 *  - Solo OV con estado comercial 2, 3 o 4; estado comercial visible para las dos subsidiarias; fecha calculada
 *    desde las líneas pendientes (antes dependía de que la OV se hubiera vuelto a guardar).
 *
 * v3 (09/12/2026, pedido de Logística): 4 paneles.
 *  - Nuevas OV: vendedor, transportes, dirección de entrega y teléfono en la lista (sin abrir la OV).
 *  - Al crear la orden de despacho: "Generar orden" (va directo a depósito) o "Asignar turno tentativo"
 *    (custbody_ar_estado_logistica = 1; el depósito no la ve hasta que Logística la envía).
 *  - Transportes y sus direcciones se precargan de la OV (custbody32/31/33/34 y depósito intermedio) y si se
 *    cambian en el formulario se actualizan también en la OV.
 *  - Turnos: fecha, hora, factor de seguro y observaciones de logística (postGuardarTurno), con "Enviar a depósito".
 *  - getDespachos trae los datos de las columnas de Turno asignado / Petición a depósito / Despachados.
 *
 * v4 (09/12/2026, ajustes de Logística):
 *  - Nuevas OV trae la nota de la OV (memo). Al crear la orden: la fecha del formulario es la fecha tentativa del turno,
 *    se guardan hora y factor de seguro, la nota del formulario es la nota de logística y la nota de la OV editada
 *    se guarda en la OV.
 *  - postGuardarTurno solo cambia lo que viene; con "motivo" (cambio de turno en Petición a depósito) agrega una línea
 *    con el cambio y el motivo a la nota de logística.
 */

define(['N/query', 'N/search', 'N/record', 'N/runtime', 'N/file', 'N/url', 'N/ui/serverWidget',
    '/SuiteScripts/07_recalcularOVLib', 'N/format'],
    (query, search, record, runtime, file, url, serverWidget, recalcularLib, format) => {

    /** Ruta del build de React (un único index.html) en el File Cabinet. */
    const RUTA_APP = 'SuiteScripts/Suitelet logistica/index_test.html' // v3: front de prueba aparte (el de producción no se toca)

    const TIPO_ORDEN_DESPACHO = 'customtransaction_orden_despacho'
    const TIPO_ARTICULO_DESPACHO = 'customrecord_articulos_despacho'
    const CAMPO_RESPONSABLE = 'custbody_responsable_despacho'

    /** Etapa de la orden de despacho para Logística (customlist_ar_estado_logistica). Vacío = petición a depósito. */
    const ESTADO_LOGISTICA = { TENTATIVO: 1, DEPOSITO: 2 }
    /** customlist_ar_dep_intermedio de la OV: 1 = dirección del transporte inicial, 2 = del final. */
    const DEP_INTERMEDIO_OV = { inicial: 1, final: 2 }

    /** Ubicaciones desde las que se despacha: combo, disponible por ubicación y disponible total de la OV. */
    const UBICACIONES_DESPACHO = '40, 35, 15, 48, 41, 2, 45'

    /**
     * Logs de depuración (log.debug). Para verlos, el deploy tiene que tener "Nivel de log" = Debug.
     * Los errores (log.error) y los pasos importantes (log.audit) se registran siempre.
     */
    const DEBUG = true

    /**
     * Restante de una línea de OV, en unidad base (usa los alias si = salesorderitem, so = salesorder y
     * ut = unitstypeuom de la unidad de la línea).
     * custbody35 = 100: la OV se mueve con traslados internos y lo ya movido está en custcol_preparacion,
     * custcol_listo_despacho y custcol_completado (acumulados por línea, en unidad de venta: se pasan a base).
     * Si no, se mueve con remitos (ejecuciones de pedido) y lo movido es lo que ya está en remitos: quantitypicked
     * (en preparación, listo o despachado; nunca menor que quantityfulfilled). Así una OV con remito completo sale del panel 1.
     * A esto (pasado a unidad de la línea) se le resta además custcolcomprometido_cust: lo que está en órdenes
     * de despacho sin remito. Todas esas columnas las mantiene 07_recalcularOVLib.
     */
    const RESTANTE_BASE = `
        CASE WHEN so.custbody35 = 100
             THEN si.quantity - (NVL(si.custcol_preparacion, 0) + NVL(si.custcol_listo_despacho, 0)
                                 + NVL(si.custcol_completado, 0)) * NVL(ut.conversionrate, 1)
             ELSE si.quantity - GREATEST(NVL(si.quantitypicked, 0), NVL(si.quantityfulfilled, 0))
        END`

    /** 'T' si la OV va con traslados internos (custbody35 = 100). */
    const CON_TRASLADO = `CASE WHEN so.custbody35 = 100 THEN 'T' ELSE 'F' END`

    /**
     * Pendiente real de una línea en unidad de venta: restante (RESTANTE_BASE pasado a unidad de la línea) menos lo que
     * ya está en órdenes de despacho sin remito (custcolcomprometido_cust). Es lo mismo que muestra el detalle de la OV
     * (getArticulosOrden: restanteOV − enDespacho). Usa los alias si, so y ut.
     */
    const PENDIENTE_VENTA = `((${RESTANTE_BASE}) / NVL(ut.conversionrate, 1) - NVL(si.custcolcomprometido_cust, 0))`

    /** Solo artículos de stock (inventario y ensamblaje): los servicios (envío, tarimas) y descuentos no cuentan. */
    const SOLO_STOCK = `si.item IN (SELECT it.id FROM item it WHERE it.itemtype IN ('InvtPart', 'Assembly'))`

    /** Línea abierta de artículo de stock con algo pendiente de despacho. */
    const LINEA_PENDIENTE = `si.isclosed = 'F' AND ${SOLO_STOCK} AND ${PENDIENTE_VENTA} > 0.000001`

    /**
     * Estados comerciales (custbody_ra_estado_comercial) que se pueden despachar: 2 Anticipo recibido 50%,
     * 3 Pagado total, 4 Cuenta corriente. Sin estado o con 1 (Aprobación pendiente - Tentativo) no se muestran.
     */
    const ESTADOS_COMERCIALES_DESPACHO = '2, 3, 4'

    /**
     * OV con líneas pendientes (una fila por OV) y la fecha de envío prevista más temprana de esas líneas.
     * Se une como tabla (alias fx) y no como subconsulta en el SELECT: runSuiteQLPaged no admite esto último.
     */
    const PENDIENTES_OV = `(
                SELECT si.salesorder AS ov, MIN(si.expectedshipdate) AS f
                FROM salesorderitem si
                INNER JOIN salesorder so ON so.id = si.salesorder
                LEFT JOIN unitstypeuom ut ON ut.internalid = si.units
                WHERE so.status IN ('B', 'D', 'E') AND ${LINEA_PENDIENTE}
                GROUP BY si.salesorder
            ) fx`

    /**
     * Fecha que se muestra en la lista: la fecha de envío prevista más temprana de las líneas con algo pendiente
     * (se calcula siempre, no depende de que la OV se haya vuelto a guardar); si ninguna tiene, custbody_prox_fecha_envio.
     */
    const FECHA_OV = `TO_CHAR(NVL(fx.f, so.custbody_prox_fecha_envio), 'YYYY-MM-DD')`

    /**
     * Stock reservado por órdenes de despacho sin remito (de todas las OV), por artículo y ubicación del despacho,
     * en unidad base. Con remito/traslado ya no reservan: el traslado mueve el stock al guardarse y el remito
     * (pick/pack/ship) ya baja quantityavailable desde preparación.
     * Sus ? son: el despacho a excluir (el que se está editando; 0 = ninguno) y la OV (solo sus artículos).
     */
    const RESERVADO_DESPACHOS = `
        SELECT
            ad.custrecord_articulo_despacho                                    AS item,
            od.custbody_ubicacion_despacho                                     AS location,
            SUM(ad.custrecord_cantidad_despacho * NVL(ut2.conversionrate, 1))  AS reservado
        FROM customrecord_articulos_despacho ad
        INNER JOIN transaction od   ON od.id = ad.custrecord_link_orden
        LEFT JOIN salesorderitem s2 ON s2.salesorder = od.custbody_ov_despacho
                                   AND s2.custcol_uniqueid = ad.custrecord_uniqueid
        LEFT JOIN unitstypeuom ut2  ON ut2.internalid = s2.units
        WHERE ad.isinactive = 'F'
          AND od.custbodyremito_despacho IS NULL
          AND od.id <> ?
          AND ad.custrecord_articulo_despacho IN (SELECT x.item FROM salesorderitem x WHERE x.salesorder = ?)
        GROUP BY ad.custrecord_articulo_despacho, od.custbody_ubicacion_despacho`

          const RESERVADO_DESPACHOS_LIBERADOS = `
        SELECT
            ad.custrecord_articulo_despacho                                    AS item,
            od.custbody_ubicacion_despacho                                     AS location,
            SUM(ad.custrecord_cantidad_despacho * NVL(ut2.conversionrate, 1))  AS reservado
        FROM customrecord_articulos_despacho ad
        INNER JOIN transaction od   ON od.id = ad.custrecord_link_orden
        LEFT JOIN salesorderitem s2 ON s2.salesorder = od.custbody_ov_despacho
                                   AND s2.custcol_uniqueid = ad.custrecord_uniqueid
        LEFT JOIN unitstypeuom ut2  ON ut2.internalid = s2.units
        WHERE ad.isinactive = 'F'
          AND od.custbodyremito_despacho IS NULL
          AND od.id <> ? AND NVL(od.custbody_ar_estado_logistica, 2) IN (1, 2)
          AND ad.custrecord_articulo_despacho IN (SELECT x.item FROM salesorderitem x WHERE x.salesorder = ?)
        GROUP BY ad.custrecord_articulo_despacho, od.custbody_ubicacion_despacho`

    const sqlQuerys = {
        /** OV activas (pendiente de ejecución / parcialmente ejecutada / pendiente de facturación) con algo pendiente de despacho. */
        sqlSO: `
            SELECT
                so.id                               AS ov_id,
                ${FECHA_OV}                         AS fecha,
                so.tranid,
                so.entity,
                BUILTIN.DF(so.entity)               AS cliente,
                so.subsidiary,
				BUILTIN.DF(so.subsidiary)			AS subsidiaria,
                so.status,
                BUILTIN.DF(so.status)               AS estado,
                custbody_ra_estado_comercial,
                BUILTIN.DF(custbody_ra_estado_comercial) AS estado_comercial,
                ${CON_TRASLADO}                     AS con_traslado,
                BUILTIN.DF(so.salesrep)             AS vendedor,
                BUILTIN.DF(so.custbody32)           AS transporte_inicial,
                BUILTIN.DF(so.custbody31)           AS transporte_final,
                sa.addrtext                         AS direccion_entrega,
                cli.phone                           AS telefono,
                so.memo                             AS nota_ov
            FROM salesorder so
            INNER JOIN ${PENDIENTES_OV} ON fx.ov = so.id
            LEFT JOIN customer cli ON cli.id = so.entity
            LEFT JOIN transactionShippingAddress sa ON sa.nkey = so.shippingaddress
            WHERE so.status IN ('B', 'D', 'E')
              AND so.custbody_ra_estado_comercial IN (${ESTADOS_COMERCIALES_DESPACHO})
        `,

        /** OV activas que tienen pendiente el artículo ? (una fila por OV). */
        sqlSoByItem: `
            SELECT
                so.id                               AS ov_id,
                ${FECHA_OV}                         AS fecha,
                so.tranid,
                so.entity,
                BUILTIN.DF(so.entity)               AS cliente,
                so.subsidiary,
				BUILTIN.DF(so.subsidiary)				AS subsidiaria,
                so.custbody_ra_estado_comercial,
                BUILTIN.DF(custbody_ra_estado_comercial)        AS estado_comercial,
                BUILTIN.DF(so.status)               AS estado,
                ${CON_TRASLADO}                     AS con_traslado,
                BUILTIN.DF(so.salesrep)             AS vendedor,
                BUILTIN.DF(so.custbody32)           AS transporte_inicial,
                BUILTIN.DF(so.custbody31)           AS transporte_final,
                sa.addrtext                         AS direccion_entrega,
                cli.phone                           AS telefono,
                so.memo                             AS nota_ov
            FROM salesorder so
            INNER JOIN ${PENDIENTES_OV} ON fx.ov = so.id
            LEFT JOIN customer cli ON cli.id = so.entity
            LEFT JOIN transactionShippingAddress sa ON sa.nkey = so.shippingaddress
            WHERE so.status IN ('B', 'D', 'E')
                AND so.custbody_ra_estado_comercial IN (${ESTADOS_COMERCIALES_DESPACHO})
                AND EXISTS (
                    SELECT 1
                    FROM salesorderitem si
                    LEFT JOIN unitstypeuom ut ON ut.internalid = si.units
                    WHERE si.salesorder = so.id AND si.item = ? AND ${LINEA_PENDIENTE}
                )
        `,

        /** Artículos con líneas pendientes en OV activas (opciones del filtro Producto). */
        sqlProductosPendientesRemitos: `
            SELECT DISTINCT
                si.item              AS item,
                BUILTIN.DF(si.item)  AS articulo,
                i.displayname        AS descripcion
            FROM salesorderitem si
            INNER JOIN salesorder so ON so.id = si.salesorder
            INNER JOIN item i ON i.id = si.item
            WHERE so.status IN ('B', 'D', 'E')
              AND si.isclosed = 'F'
        `,

        /** Artículos con restante en líneas abiertas de OV activas (opciones del filtro Producto, ver RESTANTE_BASE). */
        sqlProductosPendientesOVs: `
            SELECT DISTINCT
                si.item              AS item,
                BUILTIN.DF(si.item)  AS articulo,
                i.displayname        AS descripcion
            FROM salesorderitem si
            INNER JOIN salesorder so ON so.id = si.salesorder
            INNER JOIN item i ON i.id = si.item
            LEFT JOIN unitstypeuom ut ON ut.internalid = si.units
            WHERE so.status IN ('B', 'D', 'E')
              AND so.custbody_ra_estado_comercial IN (${ESTADOS_COMERCIALES_DESPACHO})
              AND ${LINEA_PENDIENTE}
        `,

        /** Ubicaciones activas. */
        sqlUbicaciones: `
            SELECT id, name
            FROM location
            WHERE isinactive = 'F' AND id IN (${UBICACIONES_DESPACHO})
            ORDER BY name
        `,

        /** Direcciones de la libreta del cliente ? (opciones del select de dirección del despacho). */
        sqlDirecciones: `
            SELECT
                ab.internalid   AS id,
                ab.label,
                ea.addressee,
                ea.addrtext     AS texto
            FROM customerAddressbook ab
            INNER JOIN customerAddressbookEntityAddress ea ON ea.nkey = ab.addressbookaddress
            WHERE ab.entity = ?
            ORDER BY ab.defaultshipping DESC, ab.label
        `,

        /**
         * Líneas con restante de la OV ? (abiertas primero). Cantidades en unidad de venta.
         * disponible = suma de las ubicaciones de despacho. preparacion / listo_despacho / completado
         * solo tienen sentido en OV con traslado.
         */
        sqlArticulosOV: `
            SELECT
                si.line                                                     AS linea_ov,
                si.custcol_uniqueid                                         AS uniqueid,
                si.item,
                BUILTIN.DF(si.item)                                         AS articulo,
                i.displayname                                               AS descripcion,
                i.description                                               AS SKU,
                si.isclosed                                                 AS cerrada,
                TO_CHAR(si.expectedshipdate, 'YYYY-MM-DD')                  AS fecha_necesidad_suministro,
                ${CON_TRASLADO}                                             AS con_traslado,
                si.quantity / ut.conversionrate                             AS pedido,
                NVL(si.custcol_preparacion, 0)                              AS preparacion,
                NVL(si.custcol_listo_despacho, 0)                           AS listo_despacho,
                NVL(si.custcol_completado, 0)                               AS completado,
                (${RESTANTE_BASE}) / ut.conversionrate                      AS restante,
                i.custitem12                                                AS bultos_por_pallet,
                NVL(si.custcolcomprometido_cust, 0)                         AS comprometido,
                NVL(stock.disponible, 0) / ut.conversionrate                AS disponible
            FROM salesorderitem si
            INNER JOIN salesorder so ON so.id = si.salesorder
            INNER JOIN unitstypeuom ut ON si.units = ut.internalid
            INNER JOIN item i ON i.id = si.item
            LEFT JOIN (
                -- Disponible real: existencia usable de la subsidiaria de la OV (depósitos con "Hacer disponible el
                -- inventario" y estados disponibles) menos la demanda de las OTRAS OV en estado B/D/E con fecha de envío
                -- prevista hasta hoy + 7 días (pendiente = cantidad − mayor entre despachado y trasladado). Unidad base.
                SELECT it.item, NVL(ex.existencia, 0) - NVL(dm.demanda, 0) AS disponible
                FROM (SELECT DISTINCT x1.item FROM salesorderitem x1 WHERE x1.salesorder = ?) it
                LEFT JOIN (
                    SELECT x.item, SUM(x.q) AS existencia
                    FROM (
                        SELECT ib.item AS item, ib.quantityonhand AS q, l.subsidiary AS subs
                        FROM InventoryBalance ib
                        JOIN location l         ON l.id = ib.location
                        JOIN inventorystatus st ON st.id = ib.inventorystatus
                        WHERE l.makeinventoryavailable = 'T' AND st.inventoryavailable = 'T'
                          AND ib.item IN (SELECT x2.item FROM salesorderitem x2 WHERE x2.salesorder = ?)
                    ) x
                    WHERE x.subs IN (SELECT t2.subsidiary FROM transaction t2 WHERE t2.id = ?)
                    GROUP BY x.item
                ) ex ON ex.item = it.item
                LEFT JOIN (
                    SELECT y.item, SUM(y.pend) AS demanda
                    FROM (
                        SELECT tl.item AS item,
                               GREATEST(ABS(tl.quantity) - GREATEST(NVL(tl.quantityshiprecv, 0),
                                 (NVL(tl.custcol_preparacion, 0) + NVL(tl.custcol_listo_despacho, 0)
                                  + NVL(tl.custcol_completado, 0)) * NVL(u.conversionrate, 1)), 0) AS pend
                        FROM transactionline tl
                        JOIN transaction t       ON t.id = tl.transaction
                        LEFT JOIN unitstypeuom u ON u.internalid = tl.units
                        WHERE t.type = 'SalesOrd' AND t.status IN ('B', 'D', 'E')
                          AND t.subsidiary IN (SELECT t3.subsidiary FROM transaction t3 WHERE t3.id = ?)
                          AND t.id <> ?
                          AND tl.mainline = 'F' AND tl.isclosed = 'F'
                          AND tl.item IN (SELECT x3.item FROM salesorderitem x3 WHERE x3.salesorder = ?)
                          AND tl.expectedshipdate <= SYSDATE + 7
                    ) y
                    GROUP BY y.item
                ) dm ON dm.item = it.item
            ) stock
                ON stock.item = si.item
            WHERE si.salesorder = ?
              AND (${RESTANTE_BASE}) > 0
            ORDER BY si.isclosed, si.line
        `,

        /**
         * Líneas de la OV ? que se pueden despachar (validación al crear/guardar un despacho): igual que sqlArticulosOV
         * pero sin calcular stock, que es lo que demora.
         */
        sqlLineasOV: `
            SELECT
                si.line                     AS linea_ov,
                si.custcol_uniqueid         AS uniqueid,
                si.item,
                BUILTIN.DF(si.item)         AS articulo,
                i.displayname               AS descripcion,
                si.isclosed                 AS cerrada
            FROM salesorderitem si
            INNER JOIN salesorder so ON so.id = si.salesorder
            INNER JOIN unitstypeuom ut ON si.units = ut.internalid
            INNER JOIN item i ON i.id = si.item
            WHERE si.salesorder = ?
              AND (${RESTANTE_BASE}) > 0
        `,

        /**
         * Cabecera de la OV ? para el despacho (una fila): transportistas inicial/final (custbody32/31, id de
         * ShipItem), valor declarado, nota (memo), cliente y subsidiaria; del cliente, teléfono, email y dirección de envío por
         * defecto (texto). La usan getArticulosOrden (precarga del modal) y postGenerarOrden.
         * direccion_ov: texto de la dirección de envío de la OV (transactionShippingAddress); con él se busca cuál de la
         * libreta del cliente es (antes se cargaba la OV entera para leer shipaddresslist).
         */
        sqlDatosOV: `
            SELECT
                so.entity                           AS cliente_id,
                so.subsidiary                       AS subsidiaria_id,
                so.custbody32                       AS transporte_inicial,
                so.custbody31                       AS transporte_final,
                so.custbody33                       AS dir_transporte_inicial,
                so.custbody34                       AS dir_transporte_final,
                so.custbody_ar_dep_intermedio       AS dep_intermedio,
                so.custbody_l54_valor_declarado_2   AS valor_declarado,
                so.memo                             AS nota_ov,
                cli.phone                           AS telefono,
                cli.email                           AS email,
                ea.addrtext                         AS direccion,
                sa.addrtext                         AS direccion_ov
            FROM salesorder so
            LEFT JOIN customer cli     ON cli.id = so.entity
            LEFT JOIN entityaddress ea ON ea.nkey = cli.defaultshippingaddress
            LEFT JOIN transactionShippingAddress sa ON sa.nkey = so.shippingaddress
            WHERE so.id = ?
        `,

        /** Teléfono y email del cliente ? (contacto en el detalle de un despacho). */
        sqlContactoCliente: `
            SELECT phone, email
            FROM customer
            WHERE id = ?
        `,

        /** Transportistas activos (opciones de transporte inicial/final del despacho). */
        sqlTransportistas: `
            SELECT id, displayname, description
            FROM shipitem
            WHERE isinactive = 'F'
            ORDER BY displayname
        `,

        /** Dirección (description) del transportista ? elegido como depósito intermedio. */
        sqlDireccionTransportista: `SELECT description FROM shipitem WHERE id = ?`,

        /**
         * Disponible de cada línea abierta de la OV ? en cada ubicación con stock, en unidad de venta.
         * Al stock se le resta lo reservado por órdenes de despacho sin remito en turno tentativo o pasadas a depósito
         * (RESERVADO_DESPACHOS_LIBERADOS, su ? es el despacho que se edita); puede quedar negativo.
         */
        sqlDisponiblePorUbicacion: `
            SELECT
                si.line                                                                     AS linea_ov,
                si.item,
                stock.location                                                              AS ubicacion_id,
                (stock.disponible - NVL(res.reservado, 0)) / ut.conversionrate             AS disponible
            FROM salesorderitem si
            INNER JOIN unitstypeuom ut ON si.units = ut.internalid
            INNER JOIN (
                SELECT
                    item,
                    location,
                    SUM(NVL(quantityavailable, 0)) AS disponible
                FROM InventoryBalance
                WHERE location IN (${UBICACIONES_DESPACHO})
                  AND item IN (SELECT x.item FROM salesorderitem x WHERE x.salesorder = ?)
                GROUP BY item, location
            ) stock
                ON stock.item = si.item
            LEFT JOIN (${RESERVADO_DESPACHOS_LIBERADOS}) res
                ON res.item = stock.item AND res.location = stock.location
            WHERE si.salesorder = ?
              AND si.isclosed = 'F'
        `,

        /**
         * Órdenes de despacho con su remito (ejecución de pedido o traslado de inventario).
         * estado_remito_id: 0 sin remito, 1 preparación, 2 listo para despacho, 3 despachado.
         * cliente: "número nombre" (entityid + altname), igual que BUILTIN.DF(entity) en las OV.
         * Termina en WHERE para poder agregar condiciones con AND (ver getDetalleDespacho).
         */
        sqlDespachos: `
            SELECT
                od.id                                        AS despacho_id,
                od.tranid                                    AS numero,
                od.custbody_flete_x_posicin                  AS flete_por_posicion,
                TO_CHAR(od.trandate, 'YYYY-MM-DD')           AS fecha,
                od.custbody_cliente                          AS cliente_id,
                cli.entityid || ' ' || cli.altname           AS cliente,
                od.custbody_ubicacion_despacho               AS ubicacion_id,
                BUILTIN.DF(od.custbody_ubicacion_despacho)   AS ubicacion,
                od.subsidiary                                AS subsidiaria_id,
                BUILTIN.DF(od.subsidiary)                    AS subsidiaria,
                od.custbody_ov_despacho                      AS ov_id,
                BUILTIN.DF(od.custbody_ov_despacho)          AS ov_numero,
                ov.tranid                                    AS ov_tranid,
                od.custbody_responsable_despacho             AS responsable_id,
                BUILTIN.DF(od.custbody_responsable_despacho) AS responsable,
                od.memo                                      AS nota,
                od.custbody_trans_inicial_despacho           AS transporte_inicial,
                od.custbody_trasn_final_despacho             AS transporte_final,
                od.custbody_valor_declarado_transporte       AS valor_declarado,
                od.custbody_direccion_despacho               AS direccion,
                od.custbody_deposito_traspaso                AS deposito_traspaso,
                NVL(od.custbody_ar_estado_logistica, 2)      AS estado_logistica,
                TO_CHAR(od.custbody_ar_fecha_turno, 'YYYY-MM-DD') AS fecha_turno,
                od.custbody_ar_hora_turno                    AS hora_turno,
                od.custbody_ar_factor_seguro                 AS factor_seguro,
                od.custbody_ar_obs_logistica                 AS obs_logistica,
                BUILTIN.DF(od.custbody_trans_inicial_despacho) AS transporte_inicial_nombre,
                BUILTIN.DF(od.custbody_trasn_final_despacho) AS transporte_final_nombre,
                BUILTIN.DF(sov.salesrep)                     AS vendedor,
                ov.custbody_ar_modalidad_transp              AS modalidad_id,
                BUILTIN.DF(ov.custbody_ar_modalidad_transp)  AS modalidad,
                ov.custbody_ar_pago_efectivo                 AS pago_efectivo,
                ov.memo                                      AS obs_ov,
                TO_CHAR(ov.custbody_prox_fecha_envio, 'YYYY-MM-DD') AS fecha_solicitud,
                cli.phone                                    AS telefono,
                cli.email                                    AS email,
                pal.pallets                                  AS posiciones,
                rem.id                                       AS remito_id,
                NVL(rem.custbody_l54_numero_localizado, rem.tranid) AS remito_numero,
                rem.type                                     AS remito_tipo,
                TO_CHAR(rem.trandate, 'YYYY-MM-DD')          AS remito_fecha,
                CASE
                    WHEN rem.id IS NULL         THEN 0
                    WHEN rem.type = 'ItemShip'  THEN CASE ifu.shipstatus WHEN 'A' THEN 1 WHEN 'B' THEN 2 WHEN 'C' THEN 3 END
                    WHEN rem.type = 'InvTrnfr'  THEN rem.custbodyestado_remito
                END                                          AS estado_remito_id
            FROM transaction od
            LEFT JOIN transaction rem     ON rem.id = od.custbodyremito_despacho
            LEFT JOIN itemfulfillment ifu ON ifu.id = rem.id
            LEFT JOIN transaction ov      ON ov.id = od.custbody_ov_despacho
            LEFT JOIN customer cli        ON cli.id = od.custbody_cliente
            LEFT JOIN salesorder sov      ON sov.id = od.custbody_ov_despacho
            LEFT JOIN (
                SELECT
                    ad.custrecord_link_orden                                        AS despacho_id,
                    ROUND(SUM(ad.custrecord_cantidad_despacho / i.custitem12), 2)   AS pallets
                FROM customrecord_articulos_despacho ad
                INNER JOIN item i ON i.id = ad.custrecord_articulo_despacho
                WHERE ad.isinactive = 'F'
                  AND i.custitem12 > 0
                GROUP BY ad.custrecord_link_orden
            ) pal ON pal.despacho_id = od.id
            WHERE od.recordtype = 'customtransaction_orden_despacho'
        `,

        /**
         * Artículos del despacho ? (una fila por línea de la OV, unidas por custcol_uniqueid): lo despachado y el
         * total de la línea, en unidad de venta. El restante y el disponible para editar los pide el front aparte
         * (getArticulosOrden y getDisponibleUbicaciones) al momento de editar.
         */
        sqlArticulosDespacho: `
            SELECT
                ad.id                                           AS linea_id,
                ad.custrecord_uniqueid                          AS uniqueid,
                ad.custrecord_articulo_despacho                 AS item,
                BUILTIN.DF(ad.custrecord_articulo_despacho)     AS articulo,
                i.displayname                                   AS descripcion,
                ad.custrecord_cantidad_despacho                 AS cantidad,
                ad.custrecord_detalle_inventario                AS detalle_inventario,
                si.line                                         AS linea_ov,
                si.quantity / ut.conversionrate                 AS total
            FROM customrecord_articulos_despacho ad
            INNER JOIN transaction od ON od.id = ad.custrecord_link_orden
            LEFT JOIN item i ON i.id = ad.custrecord_articulo_despacho
            LEFT JOIN salesorderitem si
                   ON si.salesorder = od.custbody_ov_despacho
                  AND si.custcol_uniqueid = ad.custrecord_uniqueid
            LEFT JOIN unitstypeuom ut ON ut.internalid = si.units
            WHERE ad.custrecord_link_orden = ?
              AND ad.isinactive = 'F'
        `,

        /** Filas de artículos activas de un despacho (cantidades anteriores al editar). */
        sqlArticulosDespachoIds: `
            SELECT
                id,
                custrecord_articulo_despacho  AS item,
                custrecord_uniqueid           AS uniqueid,
                custrecord_cantidad_despacho  AS cantidad
            FROM customrecord_articulos_despacho
            WHERE custrecord_link_orden = ?
              AND isinactive = 'F'
        `,

        sqlTranid: `SELECT tranid FROM transaction WHERE id = ?`,

        /** Turno actual de la orden de despacho ? (para validar "enviar" y armar la línea del cambio de turno). */
        sqlTurnoDespacho: `
            SELECT
                TO_CHAR(custbody_ar_fecha_turno, 'YYYY-MM-DD') AS fecha_turno,
                custbody_ar_hora_turno                         AS hora_turno,
                custbody_ar_obs_logistica                      AS obs_logistica
            FROM transaction
            WHERE id = ?
        `,

        sqlComercialStatus: `SELECT recordid, name FROM CUSTOMLIST_RA_ESTADO_COMERCIAL_OV ORDER BY recordid ASC`,
    }


    const onRequest = (context) => {
        const { request, response } = context
        const params = request.parameters
        const { endpoint } = params
        const nombre = `${request.method} ${endpoint || '(app)'}`
        const inicio = Date.now()

        logDebug(`→ ${nombre}`, { params, usuario: usuarioActual() })

        try {
            if (request.method === 'GET') {
                if (!endpoint) return servirApp(response)
                if (endpoint === 'app') return servirApp(response)
                if (endpoint === 'getOpciones') return responder(response, getOpciones())
                if (endpoint === 'getOrdenes') return responder(response, getOrdenes(params))
                if (endpoint === 'getArticulosOrden') return responder(response, getArticulosOrden(params))
                if (endpoint === 'getDisponibleUbicaciones') return responder(response, getDisponibleUbicaciones(params))
                if (endpoint === 'getDespachos') return responder(response, getDespachos())
                if (endpoint === 'getDetalleDespacho') return responder(response, getDetalleDespacho(params))
                return responderError(response, `Endpoint GET desconocido: ${endpoint}`)
            }

            if (request.method === 'POST') {
                const body = leerBody(request)
                logDebug(`${nombre} body`, body)
                if (endpoint === 'postGenerarOrden') return responder(response, postGenerarOrden(body))
                if (endpoint === 'postGuardarDespacho') return responder(response, postGuardarDespacho(body))
                if (endpoint === 'postGuardarTurno') return responder(response, postGuardarTurno(body))
                return responderError(response, `Endpoint POST desconocido: ${endpoint}`)
            }

            return responderError(response, `Método no soportado: ${request.method}`)
        } catch (e) {
            log.error({ title: `✗ ${nombre} (${Date.now() - inicio} ms)`, details: detalleError(e) })
            return responderError(response, e.message || String(e))
        } finally {
            logDebug(`← ${nombre}`, {
                ms: Date.now() - inicio,
                gobernanzaRestante: runtime.getCurrentScript().getRemainingUsage(),
            })
        }
    }

    // ───────────────────────── Endpoints GET ─────────────────────────

    /** Opciones fijas de los formularios: productos con OV pendientes y ubicaciones. */
    function getOpciones() {
        const productos = ejecutar(sqlQuerys.sqlProductosPendientesOVs)
            .map((p) => ({ value: String(p.item), label: nombreArticulo(p.articulo, p.descripcion) }))
            .sort((a, b) => a.label.localeCompare(b.label))
        const ubicaciones = ejecutar(sqlQuerys.sqlUbicaciones)
            .map((u) => ({ value: String(u.id), label: u.name }))
        const comercialStatus = ejecutar(sqlQuerys.sqlComercialStatus)
            .map((s)=>({value: String(s.recordid), label: s.name}))
        logDebug('getOpciones', { productos: productos.length, ubicaciones: ubicaciones.length })
        return { productos, ubicaciones, comercialStatus }
    }

    /**
     * OV activas agrupadas por cliente, más el usuario actual (para el responsable del despacho).
     * Con ?producto=<id de artículo> trae solo las OV que tienen ese artículo pendiente.
     * Los filtros de cliente y fecha se aplican en el frontend.
     */
    function getOrdenes({ producto }) {
        const filas = producto
            ? ejecutar(sqlQuerys.sqlSoByItem, [requerirId(producto, 'producto')])
            : ejecutar(sqlQuerys.sqlSO)
        const clientes = obtenerClientes(filas)
        logDebug('getOrdenes', {
            producto: producto || null,
            filas: filas.length,
            clientes: Object.keys(clientes).length,
            ovs: Object.values(clientes).reduce((n, c) => n + c.ovs.length, 0),
        })
        return { usuario: usuarioActual(), clientes }
    }

    /**
     * Artículos con restante de una OV (?ovId=), una fila por línea (abiertas primero). En unidad de venta.
     * `restante` ya descuenta lo que está en órdenes de despacho sin remito (custcolcomprometido_cust de la línea).
     * `disponible` es el Disponible real de la subsidiaria (existencia usable − demanda de otras OV a 7 días); el de
     * cada ubicación de despacho lo da getDisponibleUbicaciones.
     * `cliente`: dirección y transportes (id de ShipItem) del cliente de la OV, para precargar el modal "Generar orden".
     * `transportistas`: opciones de transporte inicial/final ([{ value, label, descripcion }]).
     */
    function getArticulosOrden({ ovId }) {
        const id = requerirId(ovId, 'ovId')
        const lineas = ejecutar(sqlQuerys.sqlArticulosOV, [id, id, id, id, id, id, id])
        const [datosOV = {}] = ejecutar(sqlQuerys.sqlDatosOV, [id])
        const direcciones = datosOV.cliente_id ? ejecutar(sqlQuerys.sqlDirecciones, [datosOV.cliente_id]) : []
        // Dirección de envío de la OV: se compara su texto con la libreta del cliente (sin cargar la OV entera).
        // Si no coincide con ninguna (dirección escrita a mano en la OV), el select queda vacío y se usa ese texto.
        const textoOV = normalizarDireccion(datosOV.direccion_ov)
        const enLibreta = textoOV ? direcciones.find((d) => normalizarDireccion(d.texto) === textoOV) : null
        const direccionId = enLibreta ? enLibreta.id : ''
        logDebug(`getArticulosOrden ov ${id}`, { lineas: lineas.length })

        const cliente = {
            direccion: datosOV.direccion_ov || datosOV.direccion,
            telefono: datosOV.telefono,
            email: datosOV.email,
            transporteInicial: datosOV.transporte_inicial,
            transporteFinal: datosOV.transporte_final,
            direccionTransporteInicial: datosOV.dir_transporte_inicial || '',
            direccionTransporteFinal: datosOV.dir_transporte_final || '',
            depositoIntermedio: { 1: 'inicial', 2: 'final' }[datosOV.dep_intermedio] || '',
            valorDeclarado: datosOV.valor_declarado,
            notaOV: datosOV.nota_ov,
            direccionId: direccionId == null || direccionId === '' ? '' : String(direccionId),
            direcciones: direcciones.map((d) => ({
                value: String(d.id),
                label: d.label || d.addressee || String(d.texto || '').split('\n')[0],
                texto: d.texto,
            })),
        }
        const articulos = lineas.map((l) => {
            const cerrada = l.cerrada === 'T'
            const restanteOV = cantidad(l.restante)
            const comprometido = cerrada ? 0 : Math.min(restanteOV, cantidad(l.comprometido))
            return {
                id: l.linea_ov,
                lineaOv: l.linea_ov,
                uniqueId: l.uniqueid,
                item: l.item,
                nombre: nombreArticulo(l.articulo, l.descripcion),
                sku: l.sku, // SuiteQL devuelve los alias en minúscula
                cerrada,
                fechaNecesidadSuministro: l.fecha_necesidad_suministro,
                conTraslado: l.con_traslado === 'T',
                pedido: cantidad(l.pedido),
                preparacion: cantidad(l.preparacion),
                listoDespacho: cantidad(l.listo_despacho),
                completado: cantidad(l.completado),
                restanteOV,
                enDespacho: comprometido,
                restante: cantidad(restanteOV - comprometido),
                disponible: cantidad(l.disponible),
                bultosPorPallet: l.bultos_por_pallet == null ? null : Number(l.bultos_por_pallet),
            }
        })
        return { articulos, cliente, transportistas: obtenerTransportistas() }
    }

    /**
     * Disponible de las líneas abiertas de la OV (?ovId=) en cada ubicación, en unidad de venta:
     * { [ubicacionId]: { [lineaOv]: disponible } }. Las ubicaciones sin stock no vienen.
     * despachoId (opcional): despacho que se está editando; su cantidad no se cuenta como reservada.
     */
    function getDisponibleUbicaciones({ ovId, despachoId }) {
        const id = requerirId(ovId, 'ovId')
        const excluido = despachoId ? requerirId(despachoId, 'despachoId') : 0
        const porUbicacion = {}
        ejecutar(sqlQuerys.sqlDisponiblePorUbicacion, [id, excluido, id, id]).forEach((f) => {
            if (!porUbicacion[f.ubicacion_id]) porUbicacion[f.ubicacion_id] = {}
            porUbicacion[f.ubicacion_id][f.linea_ov] = cantidad(f.disponible)
        })
        logDebug(`getDisponibleUbicaciones ov ${id}`, { ubicaciones: Object.keys(porUbicacion).length })
        return porUbicacion
    }

    /** Lista de órdenes de despacho + opciones de los filtros (solo valores que tienen despachos). */
    function getDespachos() {
        const filas = ejecutar(sqlQuerys.sqlDespachos)
        logDebug('getDespachos', { despachos: filas.length })
        return {
            despachos: filas.map(mapearDespacho),
            opciones: {
                clientes: obtenerOpciones(filas, 'cliente_id', 'cliente'),
                usuarios: obtenerOpciones(filas, 'responsable_id', 'responsable'),
                ubicaciones: obtenerOpciones(filas, 'ubicacion_id', 'ubicacion'),
                subsidiarias: obtenerOpciones(filas, 'subsidiaria_id', 'subsidiaria'),
                ordenesVenta: obtenerOpciones(filas, 'ov_id', 'ov_tranid').map((o) => ({ ...o, label: `#${o.label}` })),
            },
        }
    }

    /**
     * Un despacho (?id=) con sus artículos: total de la línea de la OV y cantidad despachada en esta orden.
     * El restante y el disponible para editar los calcula el front al momento de editar.
     */
    function getDetalleDespacho({ id }) {
        const despachoId = requerirId(id, 'id')
        const [fila] = ejecutar(`${sqlQuerys.sqlDespachos} AND od.id = ?`, [despachoId])
        if (!fila) throw new Error(`No existe la orden de despacho ${despachoId}`)

        const articulos = ejecutar(sqlQuerys.sqlArticulosDespacho, [despachoId]).map((a) => ({
            id: a.linea_id,
            uniqueId: a.uniqueid,
            item: a.item,
            nombre: nombreArticulo(a.articulo, a.descripcion),
            cantidad: cantidad(a.cantidad),
            detalleInventario: a.detalle_inventario,
            lineaOv: a.linea_ov,
            total: cantidad(a.total),
        }))
        logDebug(`getDetalleDespacho ${despachoId}`, { remito: fila.remito_id, articulos: articulos.length })

        const [cli = {}] = fila.cliente_id ? ejecutar(sqlQuerys.sqlContactoCliente, [fila.cliente_id]) : []
        return {
            ...mapearDespacho(fila),
            articulos,
            transportistas: obtenerTransportistas(),
            contacto: { telefono: cli.phone, email: cli.email },
        }
    }

    // ───────────────────────── Endpoints POST ─────────────────────────

    /**
     * Crea una orden de despacho desde una OV y una fila de customrecord_articulos_despacho por línea de la OV,
     * y suma lo despachado al custcolcomprometido_cust de cada línea de la OV.
     * Body: { ovId, fecha (YYYY-MM-DD), ubicacion, nota, transporteInicial, transporteFinal (id de ShipItem),
     *         valorDeclarado, fleteXPosicion, direccion, depositoIntermedio ('inicial' | 'final' | ''),
     *         articulos: [{ uniqueId, item, lineaOv, cantidad }] }
     * El responsable es siempre el usuario actual (no se toma del body).
     */
    function postGenerarOrden(body) {
        const ovId = requerirId(body.ovId, 'ovId')
        const ubicacion = requerirId(body.ubicacion, 'ubicacion')
        const fecha = parsearFecha(body.fecha)
        const limites = limitesDespacho(ovId)
        logDebug(`postGenerarOrden ov ${ovId}: líneas de la OV`, limites)
        const cantidades = validarArticulos(body.articulos, limites)
        logDebug(`postGenerarOrden ov ${ovId}: cantidades validadas por línea`, cantidades)

        const [ov = {}] = ejecutar(sqlQuerys.sqlDatosOV, [ovId])
        logDebug(`postGenerarOrden ov ${ovId}: datos de la OV`, ov)

        // Modo estándar (más rápido que dinámico); el sourcing de los campos dependientes se hace al guardar.
        const od = record.create({ type: TIPO_ORDEN_DESPACHO, isDynamic: false })
        logDebug('postGenerarOrden: campos disponibles en la orden de despacho', od.getFields())
        // La orden de despacho (transacción solo cabecera) no tiene entity ni location nativos: usa campos custom.
        paso('custbody_cliente', () => od.setValue({ fieldId: 'custbody_cliente', value: valorLista(ov.cliente_id) }))
        paso('subsidiary', () => setSiExiste(od, 'subsidiary', valorLista(ov.subsidiaria_id)))
        paso('custbody_subsidiaria', () => od.setValue({ fieldId: 'custbody_subsidiaria', value: valorLista(ov.subsidiaria_id) }))
        paso('fecha', () => setFecha(od, fecha))
        paso('custbody_ubicacion_despacho', () => od.setValue({ fieldId: 'custbody_ubicacion_despacho', value: ubicacion }))
        paso('custbody_ov_despacho', () => od.setValue({ fieldId: 'custbody_ov_despacho', value: ovId }))
        paso(CAMPO_RESPONSABLE, () => setResponsable(od, runtime.getCurrentUser()))
        const tentativo = body.etapa === 'tentativo'
        paso('custbody_ar_estado_logistica', () => od.setValue({
            fieldId: 'custbody_ar_estado_logistica',
            value: tentativo ? ESTADO_LOGISTICA.TENTATIVO : ESTADO_LOGISTICA.DEPOSITO,
        }))
        // Al crear, el valor declarado sale de la OV (en el front es de solo lectura); si no tiene, queda vacío.
        paso('cabecera (memo y transportes)', () =>
            setCabecera(od, { ...body, valorDeclarado: ov.valor_declarado }))

        // v4: la fecha del formulario es la fecha tentativa del turno; hora y factor de seguro opcionales.
        paso('turno (fecha, hora y factor de seguro)', () => {
            od.setValue({ fieldId: 'custbody_ar_fecha_turno', value: fecha })
            if ('horaTurno' in body) od.setValue({ fieldId: 'custbody_ar_hora_turno', value: horaTurno(body.horaTurno) })
            if ('factorSeguro' in body) od.setValue({ fieldId: 'custbody_ar_factor_seguro', value: valorDeclarado(body.factorSeguro, 'Factor de seguro') })
        })

        const despachoId = paso('guardar orden de despacho', () =>
            od.save({ enableSourcing: true, ignoreMandatoryFields: false }))
        log.audit({ title: `Orden de despacho ${despachoId} creada`, details: { ovId, cantidades } })

        let articulosCreados = []
        try {
            articulosCreados = crearArticulos(despachoId, cantidades)
            actualizarComprometido(ovId, {}, soloCantidades(cantidades))
        } catch (e) {
            // Sin artículos o sin el comprometido de la OV la orden no sirve: se borra para no dejarla a medias.
            log.error({ title: `Error completando el despacho ${despachoId}; se elimina`, details: detalleError(e) })
            articulosCreados.forEach((artId) => record.delete({ type: TIPO_ARTICULO_DESPACHO, id: artId }))
            record.delete({ type: TIPO_ORDEN_DESPACHO, id: despachoId })
            log.audit({ title: `Orden de despacho ${despachoId} eliminada por el error anterior`, details: '' })
            throw e
        }

        // Transportes cambiados en el formulario → también en la OV. Si falla, la orden ya está creada: solo se avisa.
        let avisoOV = null
        try {
            actualizarTransportesOV(ovId, ov, body)
        } catch (e) {
            log.error({ title: `No se pudieron actualizar los transportes de la OV ${ovId}`, details: detalleError(e) })
            avisoOV = `La orden se creó, pero no se pudieron actualizar los transportes o la nota en la OV: ${e.message}`
        }

        const [fila] = ejecutar(sqlQuerys.sqlTranid, [despachoId])
        return { id: despachoId, tranid: fila ? fila.tranid : String(despachoId), tentativo, avisoOV }
    }

    /**
     * Guarda en la OV los transportes, sus direcciones y el depósito intermedio del formulario, solo si cambiaron.
     * ov: fila de sqlDatosOV (valores actuales). Con submitFields (no recarga la OV entera).
     */
    function actualizarTransportesOV(ovId, ov, body) {
        // Solo con el front v3 (manda las direcciones de los transportes); otro front no toca la OV.
        if (!('direccionTransporteInicial' in body) || !('direccionTransporteFinal' in body)) return
        const notaNueva = 'notaOV' in body && texto(body.notaOV) !== texto(ov.nota_ov) ? { memo: texto(body.notaOV) } : {}
        const nuevos = {
            custbody32: idOpcional(body.transporteInicial, 'transporteInicial'),
            custbody31: idOpcional(body.transporteFinal, 'transporteFinal'),
            custbody33: texto(body.direccionTransporteInicial),
            custbody34: texto(body.direccionTransporteFinal),
            custbody_ar_dep_intermedio: DEP_INTERMEDIO_OV[body.depositoIntermedio] || '',
        }
        const actuales = {
            custbody32: ov.transporte_inicial,
            custbody31: ov.transporte_final,
            custbody33: ov.dir_transporte_inicial,
            custbody34: ov.dir_transporte_final,
            custbody_ar_dep_intermedio: ov.dep_intermedio,
        }
        const values = {}
        Object.keys(nuevos).forEach((campo) => {
            if (String(nuevos[campo] ?? '') !== String(actuales[campo] ?? '')) values[campo] = nuevos[campo]
        })
        const depDir = body.depositoIntermedio === 'inicial' ? nuevos.custbody33
            : body.depositoIntermedio === 'final' ? nuevos.custbody34 : ''
        if ('custbody_ar_dep_intermedio' in values || values.custbody33 !== undefined || values.custbody34 !== undefined) {
            values.custbody_ar_dir_dep_intermedio = depDir
        }
        Object.assign(values, notaNueva) // v4: nota de la OV editada en el formulario
        if (!Object.keys(values).length) return
        paso(`actualizar transportes de la OV ${ovId}`, () => record.submitFields({
            type: record.Type.SALES_ORDER,
            id: ovId,
            values,
            options: { enableSourcing: false, ignoreMandatoryFields: true },
        }))
        log.audit({ title: `Transportes de la OV ${ovId} actualizados desde Logística`, details: values })
    }

    /**
     * Datos del turno de una orden de despacho (panel Turno asignado).
     * Body: { despachoId, fechaTurno (YYYY-MM-DD | ''), horaTurno ('HH:MM' | ''), factorSeguro, obsLogistica,
     *         enviar (true → pasa a "Petición realizada a depósito"; exige fecha y hora) }
     */
    function postGuardarTurno(body) {
        const despachoId = requerirId(body.despachoId, 'despachoId')
        const values = {}
        if ('horaTurno' in body) values.custbody_ar_hora_turno = horaTurno(body.horaTurno)
        if ('fechaTurno' in body) values.custbody_ar_fecha_turno = body.fechaTurno ? parsearFecha(body.fechaTurno) : ''
        if ('factorSeguro' in body) values.custbody_ar_factor_seguro = valorDeclarado(body.factorSeguro, 'Factor de seguro')
        if ('obsLogistica' in body) values.custbody_ar_obs_logistica = texto(body.obsLogistica)

        const [actual = {}] = ejecutar(sqlQuerys.sqlTurnoDespacho, [despachoId])
        if (body.enviar) {
            const fecha = 'fechaTurno' in body ? body.fechaTurno : actual.fecha_turno
            const hora = 'horaTurno' in body ? values.custbody_ar_hora_turno : actual.hora_turno
            if (!fecha || !hora) throw new Error('Para enviar a depósito cargá la fecha y la hora del turno')
            values.custbody_ar_estado_logistica = ESTADO_LOGISTICA.DEPOSITO
        }
        // v4: cambio de turno en "Petición realizada a depósito": motivo obligatorio, queda en la nota de logística.
        if ('motivo' in body) {
            const motivo = texto(body.motivo).trim()
            if (motivo.length < 5) throw new Error('Contá el motivo del cambio de turno')
            if (!body.fechaTurno || !values.custbody_ar_hora_turno) throw new Error('Cargá la nueva fecha y hora del turno')
            // Fecha y hora en la zona horaria del usuario (el servidor de NetSuite no está en Argentina).
            const ahora = format.format({ value: new Date(), type: format.Type.DATETIME })
            const fmt = (iso) => (iso ? iso.split('-').reverse().join('/') : 'sin fecha')
            const linea = `[${ahora} `
                + `${runtime.getCurrentUser().name}] Turno cambiado de ${fmt(actual.fecha_turno)} ${actual.hora_turno || ''} `
                + `a ${fmt(body.fechaTurno)} ${values.custbody_ar_hora_turno}. Motivo: ${motivo}`
            values.custbody_ar_obs_logistica = [texto(actual.obs_logistica).trim(), linea].filter(Boolean).join('\n')
        }
        // La nota de logística también va a la nota de la orden (la que ve Depósito).
        if ('custbody_ar_obs_logistica' in values) {
            values.memo = values.custbody_ar_obs_logistica.slice(0, 999) // memo admite hasta 999 caracteres
            values.custbodynota_despacho = values.custbody_ar_obs_logistica
        }
        if (!Object.keys(values).length) return { id: despachoId, enviado: false }
        paso(`guardar turno del despacho ${despachoId}`, () => record.submitFields({
            type: TIPO_ORDEN_DESPACHO,
            id: despachoId,
            values,
            options: { enableSourcing: false, ignoreMandatoryFields: true },
        }))
        log.audit({ title: `Turno del despacho ${despachoId} ${body.enviar ? 'enviado a depósito' : 'guardado'}`, details: values })
        return { id: despachoId, enviado: Boolean(body.enviar) }
    }

    /**
     * Edita una orden de despacho sin remito: cabecera y artículos. El responsable y la OV no cambian.
     * Body: { despachoId, fecha, ubicacion, nota, transporte..., articulos: [{ uniqueId, item, lineaOv, cantidad }] }
     * Las líneas que no vienen (o vienen en 0) se eliminan del despacho.
     * En la OV, a custcolcomprometido_cust de cada línea se le resta la cantidad anterior y se le suma la nueva.
     */
    function postGuardarDespacho(body) {
        const despachoId = requerirId(body.despachoId, 'despachoId')
        const od = paso(`cargar despacho ${despachoId}`, () => record.load({ type: TIPO_ORDEN_DESPACHO, id: despachoId }))

        const remito = od.getValue({ fieldId: 'custbodyremito_despacho' })
        if (remito) {
            throw new Error(`El despacho ya tiene remito vinculado (${remito}); no se puede editar`)
        }

        const ovId = requerirId(od.getValue({ fieldId: 'custbody_ov_despacho' }), 'OV del despacho')
        const ubicacion = requerirId(body.ubicacion || od.getValue({ fieldId: 'custbody_ubicacion_despacho' }), 'ubicacion')

        // Cantidades actuales del despacho por línea: están dentro del comprometido de la OV.
        const filasAnteriores = ejecutar(sqlQuerys.sqlArticulosDespachoIds, [despachoId])
        const anteriores = {}
        filasAnteriores.forEach((f) => {
            if (f.uniqueid != null) anteriores[f.uniqueid] = (anteriores[f.uniqueid] || 0) + cantidad(f.cantidad)
        })

        const limites = limitesDespacho(ovId)
        logDebug(`postGuardarDespacho ${despachoId}: líneas de la OV ${ovId}`, limites)
        const cantidades = validarArticulos(body.articulos, limites)
        const nuevas = soloCantidades(cantidades)
        logDebug(`postGuardarDespacho ${despachoId}: cantidades por línea`, { anteriores, nuevas })

        // Primero la OV: si falla, no se tocó nada del despacho.
        actualizarComprometido(ovId, anteriores, nuevas)
        try {
            if (body.fecha) paso('fecha', () => setFecha(od, parsearFecha(body.fecha)))
            paso('custbody_ubicacion_despacho', () => od.setValue({ fieldId: 'custbody_ubicacion_despacho', value: ubicacion }))
            paso('cabecera (memo y transportes)', () => setCabecera(od, body))
            paso(`guardar despacho ${despachoId}`, () => od.save({ enableSourcing: true, ignoreMandatoryFields: false }))
            sincronizarArticulos(despachoId, cantidades, filasAnteriores)
        } catch (e) {
            log.error({ title: `Error guardando el despacho ${despachoId}; se revierte el comprometido de la OV ${ovId}`, details: detalleError(e) })
            try {
                actualizarComprometido(ovId, nuevas, anteriores)
            } catch (e2) {
                log.error({ title: `No se pudo revertir el comprometido de la OV ${ovId}; revisar a mano`, details: { anteriores, nuevas, error: detalleError(e2) } })
            }
            throw e
        }

        log.audit({ title: `Orden de despacho ${despachoId} actualizada`, details: { ovId, anteriores, nuevas } })
        return { id: despachoId }
    }

    // ───────────────────────── Lógica de despacho ─────────────────────────

    /**
     * Líneas abiertas de la OV que se pueden despachar: { lineas: { [uniqueid]: { item, lineaOv, nombre } } }.
     * La cantidad no se limita: se puede despachar más que lo pendiente de la OV y aunque no haya stock en la ubicación.
     */
    function limitesDespacho(ovId) {
        const lineas = {}
        ejecutar(sqlQuerys.sqlLineasOV, [ovId]).forEach((l) => {
            if (l.cerrada === 'T' || l.uniqueid == null) return
            lineas[l.uniqueid] = {
                item: l.item,
                lineaOv: l.linea_ov,
                nombre: nombreArticulo(l.articulo, l.descripcion),
            }
        })
        return { lineas }
    }

    /**
     * Valida que cada línea sea de la OV y tenga una cantidad entera mayor a 0 (sin tope por restante ni por stock).
     * Devuelve { [uniqueid]: { item, cantidad } }.
     */
    function validarArticulos(articulos, limites) {
        if (!Array.isArray(articulos) || !articulos.length) {
            throw new Error('No hay artículos con cantidad para despachar')
        }

        const porLinea = {}
        articulos.forEach((a) => {
            const uniqueId = requerirId(a.uniqueId, 'uniqueId')
            const cantidad = Number(a.cantidad)
            const linea = limites.lineas[uniqueId]
            if (!linea) throw new Error(`La línea ${a.lineaOv || uniqueId} no tiene cantidad pendiente en la OV`)
            if (!Number.isInteger(cantidad) || cantidad <= 0) {
                throw new Error(`Cantidad inválida para ${linea.nombre} (línea ${linea.lineaOv}): ${a.cantidad}`)
            }
            if (!porLinea[uniqueId]) porLinea[uniqueId] = { item: linea.item, cantidad: 0 }
            porLinea[uniqueId].cantidad += cantidad
        })
        return porLinea
    }

    /**
     * Crea una fila de artículos por cada línea de la OV y devuelve sus ids.
     * Si una falla, borra las creadas y relanza el error.
     */
    function crearArticulos(despachoId, lineas) {
        const creados = []
        try {
            Object.keys(lineas).forEach((uniqueId) => {
                creados.push(crearArticulo(despachoId, uniqueId, lineas[uniqueId]))
            })
        } catch (e) {
            log.error({ title: `Falló crear artículos del despacho ${despachoId}; se borran ${creados.length} creados`, details: detalleError(e) })
            creados.forEach((id) => record.delete({ type: TIPO_ARTICULO_DESPACHO, id }))
            throw e
        }
        logDebug(`Artículos creados para el despacho ${despachoId}`, creados)
        return creados
    }

    /** { [uniqueid]: cantidad } a partir de las líneas validadas ({ [uniqueid]: { item, cantidad } }). */
    function soloCantidades(lineas) {
        const cantidades = {}
        Object.keys(lineas).forEach((uniqueId) => { cantidades[uniqueId] = lineas[uniqueId].cantidad })
        return cantidades
    }

    /** Resta `anteriores` y suma `nuevas` ({ [uniqueid]: cantidad }) al comprometido de la OV (07_recalcularOVLib). */
    function actualizarComprometido(ovId, anteriores, nuevas) {
        paso(`actualizar el comprometido de la OV ${ovId}`, () => recalcularLib.actualizarComprometido(ovId, anteriores, nuevas))
    }

    /** Fila de customrecord_articulos_despacho para una línea de la OV (custrecord_uniqueid = custcol_uniqueid). */
    function crearArticulo(despachoId, uniqueId, { item, cantidad }) {
        const rec = record.create({ type: TIPO_ARTICULO_DESPACHO })
        rec.setValue({ fieldId: 'custrecord_link_orden', value: despachoId })
        rec.setValue({ fieldId: 'custrecord_articulo_despacho', value: Number(item) })
        rec.setValue({ fieldId: 'custrecord_cantidad_despacho', value: cantidad })
        rec.setValue({ fieldId: 'custrecord_uniqueid', value: Number(uniqueId) })
        setSiExiste(rec, 'name', `Despacho ${despachoId} - línea ${uniqueId} - artículo ${item}`)
        return paso(`guardar línea ${uniqueId} (artículo ${item}, cantidad ${cantidad}) del despacho ${despachoId}`, () => rec.save())
    }

    /**
     * Deja las filas de artículos del despacho iguales a `lineas` ({ [uniqueid]: { item, cantidad } }):
     * actualiza, crea o borra. `filas`: las filas actuales (sqlArticulosDespachoIds).
     */
    function sincronizarArticulos(despachoId, lineas, filas) {
        const pendientes = { ...lineas }
        filas.forEach((fila) => {
            const linea = fila.uniqueid != null ? pendientes[fila.uniqueid] : null
            logDebug(`sincronizarArticulos ${despachoId}: fila ${fila.id}`, {
                uniqueid: fila.uniqueid,
                item: fila.item,
                accion: linea ? `actualizar a ${linea.cantidad}` : 'borrar',
            })
            if (linea) {
                record.submitFields({
                    type: TIPO_ARTICULO_DESPACHO,
                    id: fila.id,
                    values: { custrecord_cantidad_despacho: linea.cantidad },
                })
                delete pendientes[fila.uniqueid]
            } else {
                record.delete({ type: TIPO_ARTICULO_DESPACHO, id: fila.id })
            }
        })
        Object.keys(pendientes).forEach((uniqueId) => crearArticulo(despachoId, uniqueId, pendientes[uniqueId]))
    }

    /** Fecha del despacho: trandate (nativo) y custbody_fecha_despacho. */
    function setFecha(rec, fecha) {
        rec.setValue({ fieldId: 'trandate', value: fecha })
        rec.setValue({ fieldId: 'custbody_fecha_despacho', value: fecha })
    }

    /**
     * Nota (memo y custbodynota_despacho), dirección, transportes (listas de ShipItem: id), valor declarado y flete
     * por posición que vienen del formulario.
     * depositoIntermedio ('inicial' | 'final' | ''): en custbody_deposito_traspaso se guarda la dirección
     * (shipitem.description) de ese transportista; de ahí la toman el remito y el traslado (custbody34).
     */
    function setCabecera(rec, body) {
        const transporteDeposito = { inicial: body.transporteInicial, final: body.transporteFinal }[body.depositoIntermedio]
        // v3: si el formulario manda la dirección del transporte (la de la OV, editable) se usa esa; si no, la del transportista.
        const direccionForm = { inicial: body.direccionTransporteInicial, final: body.direccionTransporteFinal }[body.depositoIntermedio]
        const [deposito = {}] = transporteDeposito && !direccionForm
            ? ejecutar(sqlQuerys.sqlDireccionTransportista, [requerirId(transporteDeposito, 'depositoIntermedio')])
            : []
        rec.setValue({ fieldId: 'custbody_deposito_traspaso', value: texto(direccionForm || deposito.description) })
        rec.setValue({ fieldId: 'memo', value: texto(body.nota) })
        rec.setValue({ fieldId: 'custbodynota_despacho', value: texto(body.nota) })
        rec.setValue({ fieldId: 'custbody_ar_obs_logistica', value: texto(body.nota) }) // v4: la nota del formulario es la nota de logística
        rec.setValue({ fieldId: 'custbody_direccion_despacho', value: texto(body.direccion) })
        rec.setValue({ fieldId: 'custbody_trans_inicial_despacho', value: idOpcional(body.transporteInicial, 'transporteInicial') })
        rec.setValue({ fieldId: 'custbody_trasn_final_despacho', value: idOpcional(body.transporteFinal, 'transporteFinal') })
        rec.setValue({ fieldId: 'custbody_valor_declarado_transporte', value: valorDeclarado(body.valorDeclarado) })
        rec.setValue({ fieldId: 'custbody_flete_x_posicin', value: valorDeclarado(body.fleteXPosicion, 'Flete por posición') })
    }

    /** Hora del turno: '' o HH:MM. */
    function horaTurno(valor) {
        const hora = texto(valor).trim()
        if (hora && !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new Error(`Hora inválida: ${hora} (usar HH:MM)`)
        return hora
    }

    /** Id de un campo de lista opcional: vacío → '' (limpia el campo). */
    function idOpcional(valor, nombre) {
        if (valor === '' || valor == null) return ''
        return requerirId(valor, nombre)
    }

    /** Valor declarado: vacío → '' (limpia el campo); si viene, número ≥ 0. */
    function valorDeclarado(valor, nombre = 'Valor declarado') {
        if (valor === '' || valor == null) return ''
        const n = Number(valor)
        if (!Number.isFinite(n) || n < 0) throw new Error(`${nombre} inválido: ${valor}`)
        return n
    }

    /** Responsable = usuario actual. Si el campo es lista (empleado) guarda el id; si es texto, el nombre. */
    function setResponsable(rec, usuario) {
        const campo = rec.getField({ fieldId: CAMPO_RESPONSABLE })
        if (!campo) {
            log.audit({ title: `Campo ${CAMPO_RESPONSABLE} no existe en la orden de despacho; se omite`, details: '' })
            return
        }
        logDebug('setResponsable', { tipoCampo: campo.type, id: usuario.id, nombre: usuario.name })
        rec.setValue({ fieldId: CAMPO_RESPONSABLE, value: campo.type === 'select' ? usuario.id : usuario.name })
    }

    // ───────────────────────── Métodos auxiliares ─────────────────────────

    /**
     * GET sin endpoint: página de NetSuite (con menú y título) que muestra la app en un iframe.
     * El iframe apunta a este mismo Suitelet con ?endpoint=app y ocupa el resto de la pantalla
     * (alto fijo con scroll propio, así el modal queda centrado en lo visible).
     */
    function servirContenedor(response) {
        const script = runtime.getCurrentScript()
        const src = url.resolveScript({
            scriptId: script.id,
            deploymentId: script.deploymentId,
            params: { endpoint: 'app' },
        })
        const form = serverWidget.createForm({ title: 'Despachos' })
        const campo = form.addField({ id: 'custpage_app', type: serverWidget.FieldType.INLINEHTML, label: 'App' })
        campo.updateLayoutType({ layoutType: serverWidget.FieldLayoutType.OUTSIDEBELOW })
        // campo.defaultValue = `
        //     <iframe id="despachos-app" src="${src}" title="Despachos"
        //             style="display:block;border:0;min-width:600px;min-height:500px"></iframe>
        //     <script>
        //       (function () {
        //         var f = document.getElementById('despachos-app');
        //         var doc = document.documentElement;
        //         // NetSuite mete el campo en una columna angosta: ancho y alto en px hasta el borde de la ventana.
        //         // Después se descuenta lo que la página de NetSuite haya quedado con scroll (márgenes, pie),
        //         // para que el único scroll sea el de la app.
        //         function ajustar() {
        //           var r = f.getBoundingClientRect();
        //           var izquierda = r.left + window.pageXOffset;
        //           var arriba = r.top + window.pageYOffset;

        //           var ancho = Math.max(600, doc.clientWidth - izquierda - 8);
        //           f.style.width = ancho + 'px';
        //           var sobraAncho = doc.scrollWidth - doc.clientWidth;
        //           if (sobraAncho > 0) f.style.width = Math.max(600, ancho - sobraAncho) + 'px';

        //           var alto = Math.max(500, doc.clientHeight - arriba - 4);
        //           f.style.height = alto + 'px';
        //           var sobraAlto = doc.scrollHeight - doc.clientHeight;
        //           if (sobraAlto > 0) f.style.height = Math.max(500, alto - sobraAlto) + 'px';
        //         }
        //         window.addEventListener('resize', ajustar);
        //         window.addEventListener('load', ajustar);
        //         ajustar();
        //       })();
        //     </script>`
        logDebug('servirContenedor', { src })
        response.writePage(form)
    }

    /** GET sin endpoint (o ?endpoint=app): devuelve el build de React guardado en el File Cabinet, a pantalla completa. */
    function servirApp(response) {
        response.setHeader({ name: 'Content-Type', value: 'text/html; charset=utf-8' })
        try {
            const html = file.load({ id: RUTA_APP }).getContents()
            logDebug('servirApp', `${RUTA_APP} cargado (${html.length} caracteres)`)
            response.write(html)
        } catch (e) {
            log.error({ title: `No se pudo cargar ${RUTA_APP}`, details: detalleError(e) })
            response.write(`<p>No se encontró la app en <b>${RUTA_APP}</b>. Subí el index.html del build a esa ruta.</p>`)
        }
    }

    /** Ejecuta SuiteQL paginado (sin el límite de 5000 filas de runSuiteQL) y devuelve objetos por alias. */
    function ejecutar(sql, params = []) {
        const nombre = Object.keys(sqlQuerys).find((k) => sqlQuerys[k] === sql) || 'consulta armada (sqlDespachos + filtro)'
        const inicio = Date.now()
        try {
            const paginado = query.runSuiteQLPaged({ query: sql, params, pageSize: 1000 })
            const filas = []
            paginado.pageRanges.forEach((rango) => {
                paginado.fetch({ index: rango.index }).data.asMappedResults().forEach((f) => filas.push(f))
            })
            logDebug(`SQL ${nombre}`, { params, filas: filas.length, ms: Date.now() - inicio, primeraFila: filas[0] || null })
            return filas
        } catch (e) {
            log.error({ title: `SQL ${nombre} falló`, details: `${detalleError(e)}\nparams: ${JSON.stringify(params)}\n${sql}` })
            throw e
        }
    }

    /** Ejecuta un paso de armado/guardado de registro; si falla, deja en el log cuál fue. */
    function paso(descripcion, fn) {
        try {
            const resultado = fn()
            logDebug(`OK ${descripcion}`, resultado == null ? '' : resultado)
            return resultado
        } catch (e) {
            log.error({ title: `Falló: ${descripcion}`, details: detalleError(e) })
            throw e
        }
    }

    /** log.debug solo si DEBUG; serializa objetos y corta a 3900 caracteres (límite de NetSuite: 3999). */
    function logDebug(title, details) {
        if (!DEBUG) return
        let texto = details
        if (typeof details !== 'string') {
            try { texto = JSON.stringify(details) } catch (e) { texto = String(details) }
        }
        log.debug({ title: String(title).slice(0, 99), details: (texto || '').slice(0, 3900) })
    }

    /** Nombre, mensaje y stack de un error (los SuiteScriptError traen name tipo INVALID_FLD_VALUE). */
    function detalleError(e) {
        if (!e) return 'Error vacío'
        const stack = Array.isArray(e.stack) ? e.stack.join('\n') : e.stack
        return `${e.name || 'Error'}: ${e.message || String(e)}${stack ? `\n${stack}` : ''}`.slice(0, 3900)
    }

    function responder(response, data) {
        escribirJson(response, { ok: true, data })
    }

    function responderError(response, error) {
        escribirJson(response, { ok: false, error })
    }

    function escribirJson(response, payload) {
        response.setHeader({ name: 'Content-Type', value: 'application/json; charset=utf-8' })
        response.write(JSON.stringify(payload))
    }

    function leerBody(request) {
        if (!request.body) return {}
        try {
            return JSON.parse(request.body)
        } catch (e) {
            throw new Error('El body no es un JSON válido')
        }
    }

    /** Convierte un parámetro a id numérico o tira un error claro. */
    function requerirId(valor, nombre) {
        const n = Number(valor)
        if (!Number.isInteger(n) || n <= 0) throw new Error(`Parámetro "${nombre}" inválido: ${valor}`)
        return n
    }

    /** 'YYYY-MM-DD' → Date (hora local), o error claro. */
    function parsearFecha(valor) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor || '')
        if (!m) throw new Error(`Fecha inválida: ${valor}`)
        return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    }

    /** Setea un campo solo si existe en el registro (campos nativos que dependen de la configuración). */
    function setSiExiste(rec, fieldId, value) {
        if (value == null || value === '') return
        if (rec.getFields().indexOf(fieldId) === -1) {
            log.audit({ title: `Campo ${fieldId} no existe en ${rec.type}; se omite`, details: value })
            return
        }
        rec.setValue({ fieldId, value })
    }

    /** lookupFields devuelve los campos de lista como [{ value, text }]. */
    function valorLista(valor) {
        if (Array.isArray(valor)) return valor.length ? valor[0].value : null
        return valor
    }

    function texto(valor) {
        return valor == null ? '' : String(valor)
    }

    /** Texto de dirección comparable: sin espacios de más, saltos de línea ni mayúsculas/minúsculas. */
    function normalizarDireccion(valor) {
        return String(valor || '').replace(/\s+/g, ' ').trim().toUpperCase()
    }

    /** Cantidad numérica redondeada a 6 decimales (las divisiones por conversionrate pueden dejar restos). */
    function cantidad(valor) {
        return Math.round((Number(valor) || 0) * 1e6) / 1e6
    }

    /** "04.03.04.0004 - MINI CUCURUCHON..." */
    function nombreArticulo(codigo, descripcion) {
        return descripcion ? `${codigo} - ${descripcion}` : codigo
    }

    function usuarioActual() {
        const usuario = runtime.getCurrentUser()
        return { id: usuario.id, nombre: usuario.name }
    }

    /**
     * Agrupa las OV por cliente, sin repetir OV (sqlSoByItem devuelve una fila por línea):
     * { [entity]: { id, nombre, ovs: [{ id, numero, fecha, estado }] } }
     */
    function obtenerClientes(filas) {
        const clientes = {}
        filas.forEach((f) => {
            if (!clientes[f.entity]) {
                clientes[f.entity] = { id: f.entity, nombre: f.cliente, ovs: {} }
            }
            const ovs = clientes[f.entity].ovs
            if (!ovs[f.ov_id]) {
                ovs[f.ov_id] = {
                    id: f.ov_id,
                    numero: f.tranid,
                    fecha: f.fecha,
                    subsidiariaId: f.subsidiary,
                    subsidiaria: f.subsidiaria,
                    estado: f.estado,
                    estadoComercial: f.custbody_ra_estado_comercial || null, // v2: también Alta Rotación (antes solo Rapeca)
                    conTraslado: f.con_traslado === 'T',
                    vendedor: f.vendedor || '',
                    transporteInicial: f.transporte_inicial || '',
                    transporteFinal: f.transporte_final || '',
                    direccionEntrega: f.direccion_entrega || '',
                    telefono: f.telefono || '',
                    notaOV: f.nota_ov || '',
                }
            }
        })
        Object.values(clientes).forEach((c) => { c.ovs = Object.values(c.ovs) })
        return clientes
    }

    /** Transportistas activos (ShipItem) como opciones de select: [{ value: id, label: displayname }] */
    function obtenerTransportistas() {
        // descripcion: dirección del transportista (shipitem.description), se muestra debajo del select.
        return ejecutar(sqlQuerys.sqlTransportistas).map((t) => ({ value: String(t.id), label: t.displayname, descripcion: t.description }))
    }

    /** Opciones únicas para un select a partir de las filas: [{ value, label }] */
    function obtenerOpciones(filas, campoId, campoNombre) {
        const opciones = {}
        filas.forEach((f) => {
            const id = f[campoId]
            if (id != null && !opciones[id]) opciones[id] = { value: String(id), label: f[campoNombre] }
        })
        return Object.values(opciones)
    }

    /** Fila de sqlDespachos → objeto que usa el frontend. */
    function mapearDespacho(f) {
        return {
            id: f.despacho_id,
            numero: f.numero,
            fecha: f.fecha,
            clienteId: f.cliente_id,
            cliente: f.cliente,
            ubicacionId: f.ubicacion_id,
            ubicacion: f.ubicacion,
            subsidiariaId: f.subsidiaria_id,
            subsidiaria: f.subsidiaria,
            ovId: f.ov_id,
            ovNumero: f.ov_numero,
            responsableId: f.responsable_id,
            responsable: f.responsable,
            nota: f.nota,
            transporteInicial: f.transporte_inicial,
            transporteFinal: f.transporte_final,
            valorDeclarado: f.valor_declarado,
            fleteXPosicion: f.flete_por_posicion,
            direccion: f.direccion,
            depositoTraspaso: f.deposito_traspaso,
            remito: f.remito_id
                ? { id: f.remito_id, numero: f.remito_numero, tipo: f.remito_tipo, fecha: f.remito_fecha }
                : null,
            estadoRemito: Number(f.estado_remito_id) || 0,
            // v3: etapa en Logística: 'turno' (tentativo), 'deposito' (pedido al depósito) o 'despachado' (remito despachado).
            etapa: Number(f.estado_logistica) === ESTADO_LOGISTICA.TENTATIVO ? 'turno'
                : Number(f.estado_remito_id) === 3 ? 'despachado' : 'deposito',
            fechaTurno: f.fecha_turno || '',
            horaTurno: f.hora_turno || '',
            factorSeguro: f.factor_seguro,
            obsLogistica: f.obs_logistica || '',
            transporteInicialNombre: f.transporte_inicial_nombre || '',
            transporteFinalNombre: f.transporte_final_nombre || '',
            vendedor: f.vendedor || '',
            modalidad: f.modalidad || '',
            pagoEfectivo: f.pago_efectivo === 'T',
            obsOV: f.obs_ov || '',
            fechaSolicitud: f.fecha_solicitud || '',
            telefono: f.telefono || '',
            email: f.email || '',
            posiciones: f.posiciones == null ? null : Number(f.posiciones),
        }
    }

    return {
        onRequest: onRequest
    }
})
