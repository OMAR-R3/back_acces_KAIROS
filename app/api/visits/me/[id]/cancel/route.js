export const runtime = "nodejs";
import { NextResponse } from "next/server";
import { checkRole } from "@/middlewares/auth";
import { verificarSesionVisitante } from "@/middlewares/sesionVisitante";
import { checkRateLimit } from "@/middlewares/rateLimit";
import { cancelVisitByVisitante } from "@/services/visitService";

export async function PATCH(req, { params }) {
    try {
        const payload = checkRole(req, ["visitante"]);
        await verificarSesionVisitante(payload);
        checkRateLimit(req, { keySuffix: "visita-cancelar", max: 10 });
        const { id } = await params;
        const data = await cancelVisitByVisitante(id, payload.id);
        return NextResponse.json({ success: true, data });
    } catch (error) {
        if (error?.status && error.status < 500) {
            return NextResponse.json({ success: false, error: error.message }, { status: error.status });
        }
        console.error("PATCH /api/visits/[id]/cancel:", error);
        return NextResponse.json({ success: false, error: "No se pudo cancelar la visita" }, { status: 500 });
    }
}