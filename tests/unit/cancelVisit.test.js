import { describe, it, expect, vi, beforeEach } from "vitest";

/* Mocks: mismos modulos que en visitService.test.js para que cargar
   el archivo no dispare efectos reales (DB, correos, QR, logs). */

const fetchMaybeSingle = vi.fn();
const updateMaybeSingle = vi.fn();

const updateEq = vi.fn();
const updateSelect = vi.fn(() => ({ maybeSingle: updateMaybeSingle }));
const updateChain = { eq: updateEq, select: updateSelect };
updateEq.mockReturnValue(updateChain);
const updateMock = vi.fn(() => updateChain);

const selectEq = vi.fn(() => ({ maybeSingle: fetchMaybeSingle }));
const selectMock = vi.fn(() => ({ eq: selectEq }));
const fromMock = vi.fn(() => ({ select: selectMock, update: updateMock }));

vi.mock("../../db/supabaseClient.js", () => ({
    getSupabaseClient: () => ({ from: fromMock }),
}));

vi.mock("../../utils/qrGenerator.js", () => ({
    generateQR: vi.fn(),
    generateQRToken: vi.fn(),
}));

vi.mock("../../services/emailService.js", () => ({
    sendApprovalEmail: vi.fn(),
    sendCancellationEmail: vi.fn(),
}));

vi.mock("@/services/logService.js", () => ({
    createLog: vi.fn(),
}));

const { cancelVisitByVisitante } = await import("../../services/visitService.js");

/* ========================================================= */

describe("cancelVisitByVisitante", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        fetchMaybeSingle.mockReset();
        updateMaybeSingle.mockReset();
    });

    it.each(["abc", 0, -3, 1.5, null])("rechaza id invalido (%s) con 400", async (id) => {
        await expect(cancelVisitByVisitante(id, 7)).rejects.toMatchObject({ status: 400 });
        expect(fromMock).not.toHaveBeenCalled();
    });

    it("devuelve 404 si la visita no existe", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
        await expect(cancelVisitByVisitante(10, 7)).rejects.toMatchObject({ status: 404 });
        expect(updateMock).not.toHaveBeenCalled();
    });

    it("devuelve 404 si la visita es de otro visitante (no revela que existe)", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado: "pendiente", visitante_id: 99 },
            error: null,
        });
        await expect(cancelVisitByVisitante(10, 7)).rejects.toMatchObject({ status: 404 });
        expect(updateMock).not.toHaveBeenCalled();
    });

    it("es idempotente: si ya esta cancelada no actualiza y responde ok", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado: "cancelada", visitante_id: 7 },
            error: null,
        });
        const res = await cancelVisitByVisitante(10, 7);
        expect(res).toEqual({ id: 10, estado: "cancelada" });
        expect(updateMock).not.toHaveBeenCalled();
    });

    it.each(["aprobada", "rechazada", "finalizada"])("devuelve 409 si el estado es %s", async (estado) => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado, visitante_id: 7 },
            error: null,
        });
        await expect(cancelVisitByVisitante(10, 7)).rejects.toMatchObject({ status: 409 });
        expect(updateMock).not.toHaveBeenCalled();
    });

    it("cancela una visita pendiente propia con update condicionado al estado", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado: "pendiente", visitante_id: 7 },
            error: null,
        });
        updateMaybeSingle.mockResolvedValueOnce({ data: { id: 10 }, error: null });

        const res = await cancelVisitByVisitante("10", 7);

        expect(res).toEqual({ id: 10, estado: "cancelada" });
        expect(updateMock).toHaveBeenCalledWith({ estado: "cancelada" });
        expect(updateEq).toHaveBeenCalledWith("id", 10);
        expect(updateEq).toHaveBeenCalledWith("visitante_id", 7);
        expect(updateEq).toHaveBeenCalledWith("estado", "pendiente");
    });

    it("devuelve 409 si el estado cambio entre la consulta y el update (carrera)", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado: "pendiente", visitante_id: 7 },
            error: null,
        });
        updateMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

        await expect(cancelVisitByVisitante(10, 7)).rejects.toMatchObject({ status: 409 });
    });

    it("propaga el error de la consulta sin status (se vuelve 500 en la ruta)", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "db caida" } });
        const err = await cancelVisitByVisitante(10, 7).catch((e) => e);
        expect(err.message).toBe("db caida");
        expect(err.status).toBeUndefined();
    });

    it("propaga el error del update sin status", async () => {
        fetchMaybeSingle.mockResolvedValueOnce({
            data: { id: 10, estado: "pendiente", visitante_id: 7 },
            error: null,
        });
        updateMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "fallo update" } });
        const err = await cancelVisitByVisitante(10, 7).catch((e) => e);
        expect(err.message).toBe("fallo update");
        expect(err.status).toBeUndefined();
    });
});