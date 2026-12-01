import { getSupabaseClient } from "../db/supabaseClient.js";
import { generateQR, generateQRToken } from "../utils/qrGenerator.js";
import { sendApprovalEmail, sendCancellationEmail } from "../services/emailService.js";
import { createLog } from "@/services/logService.js";
import { sendVisitStatusPush } from "./pushNotificationService.js";
/* =========================
    GET ALL - con filtros opcionales
    estado=pendiente&fecha=2026-03-22
========================= */
export const getAllVisits = async (filters = {}) => {
    let query = getSupabaseClient()
        .from("Visitas")
        .select(`
            *,
            Visitantes (id, nombre, apellido_paterno, apellido_materno, correo, telefono, created_at),
            Departamentos (*)
        `)
        .order("created_at", { ascending: false });

    if (filters.estado) query = query.eq("estado", filters.estado);
    if (filters.fecha) query = query.eq("fecha", filters.fecha);
    if (filters.depto_id) query = query.eq("depto_id", filters.depto_id);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
};

/* =========================
    GET BY ID - con documentos
========================= */
export const getVisitById = async (id) => {
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            *,
            Visitantes (id, nombre, apellido_paterno, apellido_materno, correo, telefono, created_at),
            Departamentos (*),
            Documentos (*)
        `)
        .eq("id", id)
        .single();

    if (error) throw new Error("Visita no encontrada");
    return data;
};

/* =========================
    GET BY CORREO - para extranet
========================= */
export const getVisitsByCorreo = async (correo) => {
    // Primero buscar el visitante
    const { data: visitante, error: visitanteError } = await getSupabaseClient()
        .from("Visitantes")
        .select("id")
        .eq("correo", correo)
        .maybeSingle();

    if (visitanteError) throw new Error(visitanteError.message);
    if (!visitante) return []; // No existe visitante con ese correo

    // Luego sus visitas
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            id,
            fecha,
            hora_inicio,
            motivo,
            estado,
            created_at,
            Departamentos (nombre, ubicacion)
        `)
        .eq("visitante_id", visitante.id)
        .order("created_at", { ascending: false });

    if (error) throw new Error(error.message);
    return data;
};

/* =========================
    GET BY VISITANTE ID - para la app movil (historial propio)
========================= */
export const getVisitsByVisitanteId = async (visitanteId) => {
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            id,
            fecha,
            hora_inicio,
            motivo,
            estado,
            created_at,
            Departamentos (id, nombre, ubicacion)
        `)
        .eq("visitante_id", Number(visitanteId))
        .order("fecha", { ascending: false })
        .order("hora_inicio", { ascending: false });

    if (error) throw new Error(error.message);
    return data;
};

/* =========================
    GET DETALLE - visita propia del visitante (app movil)
========================= */
export const getVisitByIdAndVisitanteId = async (id, visitanteId) => {
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            id,
            fecha,
            hora_inicio,
            motivo,
            estado,
            created_at,
            Departamentos (id, nombre, ubicacion)
        `)
        .eq("id", Number(id))
        .eq("visitante_id", Number(visitanteId))
        .maybeSingle();

    if (error) throw new Error(error.message);
    return data;
};

/* =========================
    QR de una visita del visitante (id + visitante_id)
========================= */
export const getVisitQRByIdAndVisitanteId = async (id, visitanteId) => {
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            id,
            fecha,
            hora_inicio,
            estado,
            qr_code,
            Accesos_QR (id)
        `)
        .eq("id", Number(id))
        .eq("visitante_id", Number(visitanteId))
        .maybeSingle();

    if (error) throw new Error(error.message);
    return data;
};

/* =========================
    CREATE - solo registro, sin QR ni correo
    Usado desde el formulario público
========================= */
export const createVisit = async (visitData) => {
    const { visitante_id, depto_id, fecha, hora_inicio, motivo } = visitData;

    // Validar que no exista visita duplicada
    const { data: existing, error: existingError } = await getSupabaseClient()
        .from("Visitas")
        .select("id")
        .eq("visitante_id", Number(visitante_id))
        .eq("depto_id", Number(depto_id))
        .eq("fecha", fecha)
        .eq("hora_inicio", hora_inicio)
        .maybeSingle();

    if (existingError) throw new Error(existingError.message);
    if (existing) {
        const err = new Error("Ya existe una visita registrada con esos datos");
        err.status = 409;
        throw err;
    }

    // Insertar visita en estado pendiente, sin QR aún
    const { data: visit, error: insertError } = await getSupabaseClient()
        .from("Visitas")
        .insert([{
            visitante_id: Number(visitante_id),
            depto_id: Number(depto_id),
            fecha,
            hora_inicio,
            motivo,
            estado: "pendiente",
            qr_code: null // Se genera solo al aprobar
        }])
        .select()
        .single();

    if (insertError) throw new Error(insertError.message);
    return visit;
};

/* =========================
    CREATE INTERNAL - admin registra sin aprobación
========================= */
export const createVisitInternal = async (visitData, usuario_id) => {
    const { visitante_id, depto_id, fecha, hora_inicio, motivo } = visitData;

    // Verificar duplicado
    const { data: existing } = await getSupabaseClient()
        .from("Visitas")
        .select("id")
        .eq("visitante_id", Number(visitante_id))
        .eq("depto_id", Number(depto_id))
        .eq("fecha", fecha)
        .eq("hora_inicio", hora_inicio)
        .maybeSingle();

    if (existing) throw new Error("Ya existe una visita registrada con esos datos");

    // Generar QR inmediatamente
    const token = generateQRToken();
    const qrImage = await generateQR(token);

    // Buscar datos del visitante para el correo
    const { data: visitante } = await getSupabaseClient()
        .from("Visitantes")
        .select("nombre, correo")
        .eq("id", Number(visitante_id))
        .single();

    // Insertar visita ya aprobada
    const { data: visit, error: insertError } = await getSupabaseClient()
        .from("Visitas")
        .insert([{
            visitante_id: Number(visitante_id),
            depto_id: Number(depto_id),
            fecha,
            hora_inicio,
            motivo,
            estado: "aprobada",
            qr_code: token
        }])
        .select()
        .single();

    if (insertError) throw new Error(insertError.message);

    // Registrar en historial
    await getSupabaseClient().from("Historial_Estados").insert([{
        visita_id: visit.id,
        usuario_id,
        estado_nuevo: "aprobada",
        fecha: new Date().toISOString()
    }]);

    // Enviar correo con QR
    try {
        await sendApprovalEmail({
            email: visitante.correo,
            name: visitante.nombre,
            date: fecha,
            time: hora_inicio,
            qrBase64: qrImage,
        });
    } catch (err) {
        console.error("Error enviando correo:", err.message);
    }

    return { ...visit, qr_code: token };
};

/* =========================
    UPDATE STATUS - aprobar / cancelar / finalizar
========================= */
export const updateVisitStatus = async (id, { estado, motivo }, usuario_id) => {
    const estadosValidos = ["aprobada", "cancelada", "finalizada", "rechazada"];
    if (!estadosValidos.includes(estado)) {
        throw new Error("Estado no válido");
    }

    if (estado === "cancelada" && (!motivo || motivo.trim() === "")) {
        throw new Error("El motivo es requerido para cancelar una visita");
    }
    if (estado === "rechazada" && (!motivo || motivo.trim() === "")) {
        throw new Error("El motivo es requerido para rechazar una visita");
    }

    // Obtener visita + visitante
    const { data: visit, error: fetchError } = await getSupabaseClient()
        .from("Visitas")
        .select(`*, Visitantes (nombre, correo)`)
        .eq("id", id)
        .single();

    if (fetchError || !visit) throw new Error("Visita no encontrada");

    if (visit.estado === estado) return { id, estado, motivo: motivo || null };

    if (estado === "rechazada" && visit.estado !== "pendiente") {
        const err = new Error("Solo se puede rechazar una visita pendiente");
        err.status = 409;
        throw err;
    }

    let qrToken = visit.qr_code;
    let qrImage = null;

    // Si se aprueba, generar QR
    if (estado === "aprobada") {
        qrToken = generateQRToken();
        qrImage = await generateQR(qrToken);
    }

    // Comparar y actualizar en una sola operación: solo quien conserve
    // el estado leído obtiene una fila y puede emitir notificaciones.
    const { data: updatedVisit, error: updateError } = await getSupabaseClient()
        .from("Visitas")
        .update({
            estado,
            qr_code: estado === "aprobada" ? qrToken : visit.qr_code
        })
        .eq("id", id)
        .eq("estado", visit.estado)
        .select("id")
        .maybeSingle();

    if (updateError) throw new Error(updateError.message);

    if (!updatedVisit) {
        const { data: currentVisit, error: currentError } = await getSupabaseClient()
            .from("Visitas")
            .select("estado")
            .eq("id", id)
            .maybeSingle();
        if (currentError) throw new Error(currentError.message);
        if (!currentVisit) throw new Error("Visita no encontrada");
        if (currentVisit.estado === estado) return { id, estado, motivo: motivo || null };
        const err = new Error("El estado de la visita cambió. Consulta la visita e intenta nuevamente");
        err.status = 409;
        throw err;
    }

    if (visit.estado !== estado && ["aprobada", "cancelada", "rechazada"].includes(estado)) {
        try {
            await sendVisitStatusPush({ id: visit.id, visitante_id: visit.visitante_id, estado });
        } catch {
            console.error("Push: fallo inesperado al notificar cambio de estado", { visita_id: visit.id });
        }
    }

    // Registrar en historial
    await getSupabaseClient().from("Historial_Estados").insert([{
        visita_id: id,
        usuario_id,
        estado_nuevo: estado,
        motivo: motivo || null,
        fecha: new Date().toISOString()
    }]);

    // Enviar correo — independiente del log
    try {
        if (estado === "aprobada") {
            await sendApprovalEmail({
                email: visit.Visitantes.correo,
                name: visit.Visitantes.nombre,
                date: visit.fecha,
                qrBase64: qrImage,
                time: visit.hora_inicio,
            });
        } else if (estado === "cancelada") {
            await sendCancellationEmail({
                email: visit.Visitantes.correo,
                name: visit.Visitantes.nombre,
                date: visit.fecha,
                time: visit.hora_inicio,
                motivo,
            });
        }
    } catch (err) {
        console.error("Error enviando correo:", err.message);
    }

    // Registrar log — separado del correo
    try {
        const accionLog = {
            aprobada: `Aprobó visita ID ${id} — ${visit.Visitantes?.nombre}`,
            cancelada: `Canceló visita ID ${id} — ${visit.Visitantes?.nombre} — Motivo: ${motivo}`,
            rechazada: `Rechazó visita ID ${id} — ${visit.Visitantes?.nombre} — Motivo: ${motivo}`,
            finalizada: `Finalizó visita ID ${id} — ${visit.Visitantes?.nombre}`
        };
        await createLog(Number(usuario_id), accionLog[estado]);
    } catch (err) {
        console.error("Error registrando log:", err.message);
    }

    return { id, estado, motivo: motivo || null };
};

/* =========================
    VALIDATE QR - para guardia en entrada
========================= */
export const validateQR = async (token) => {
    const { data, error } = await getSupabaseClient()
        .from("Visitas")
        .select(`
            *,
            Visitantes (nombre, correo),
            Departamentos (nombre)
        `)
        .eq("qr_code", token)
        .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) throw new Error("QR no válido");
    if (data.estado !== "aprobada") {
        throw new Error(`Visita no está aprobada (estado actual: ${data.estado})`);
    }

    return data;
};

/* =========================
    DELETE
========================= */
export const deleteVisit = async (id) => {
    const { error } = await getSupabaseClient()
        .from("Visitas")
        .delete()
        .eq("id", id);

    if (error) throw new Error(error.message);
    return { message: "Visita eliminada correctamente" };
};

export const cancelVisitByVisitante = async (id, visitante_id) => {
    const visitaId = Number(id);
    if (!Number.isInteger(visitaId) || visitaId <= 0) {
        const err = new Error("Visita inválida"); err.status = 400; throw err;
    }
    const { data: visit, error: fetchError } = await getSupabaseClient()
        .from("Visitas").select("id, estado, visitante_id").eq("id", visitaId).maybeSingle();
    if (fetchError) throw new Error(fetchError.message);
    if (!visit || Number(visit.visitante_id) !== Number(visitante_id)) {
        const err = new Error("Visita no encontrada"); err.status = 404; throw err;
    }
    if (visit.estado === "cancelada") return { id: visit.id, estado: "cancelada" };
    if (visit.estado !== "pendiente") {
        const err = new Error("Solo se puede cancelar una visita pendiente"); err.status = 409; throw err;
    }
    const { data: updated, error: updateError } = await getSupabaseClient()
        .from("Visitas").update({ estado: "cancelada" })
        .eq("id", visitaId).eq("visitante_id", visitante_id).eq("estado", "pendiente")
        .select("id").maybeSingle();
    if (updateError) throw new Error(updateError.message);
    if (!updated) {
        const err = new Error("El estado de la visita cambió. Consulta la visita e intenta nuevamente"); err.status = 409; throw err;
    }
    return { id: updated.id, estado: "cancelada" };
};