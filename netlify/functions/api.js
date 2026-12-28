const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const headers = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function respond(statusCode, data) {
  return { statusCode, headers, body: JSON.stringify(data) };
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  // Normaliza o caminho para funcionar tanto com /.netlify/functions/api/... quanto /api/...
  const rawPath = (event.path || "").replace(/^\/(\.netlify\/functions\/api|api)/, "");
  const parts = rawPath.split("/").filter(Boolean);
  const resource = parts[0] || "";
  const id = parts[1] ? decodeURIComponent(parts[1]) : null;
  const method = event.httpMethod.toUpperCase();
  let body = {};

  if (event.body) {
    try {
      body = JSON.parse(event.body);
    } catch {
      return respond(400, { error: "JSON inválido no corpo da requisição." });
    }
  }

  try {
    // GET /api/dados
    if (resource === "dados" && method === "GET") {
      const [itens, professores, reservas, tipos] = await Promise.all([
        pool.query("SELECT id, nome, tipo, descricao, patrimonio, status, imagem_url, created_at FROM sgr_itens ORDER BY nome ASC"),
        pool.query("SELECT professor_id, nome, setor, ativo, created_at FROM sgr_professores ORDER BY nome ASC"),
        pool.query("SELECT id, protocolo, professor_id, professor_nome, professor_setor, item_id, uso_data, turno, hora_inicio, hora_fim, destino, finalidade, status, retirada_em, devolucao_em, observacao_devolucao, created_at FROM sgr_reservas ORDER BY uso_data DESC, created_at DESC LIMIT 500"),
        pool.query("SELECT nome, ordem FROM tipos_item ORDER BY ordem ASC")
      ]);
      return respond(200, {
        itens: itens.rows,
        professores: professores.rows,
        reservas: reservas.rows,
        reservaItens: [],
        tipos: tipos.rows
      });
    }

    // /api/itens e /api/itens/:id
    if (resource === "itens") {
      if (method === "POST") {
        const { nome, tipo, descricao, patrimonio, status, imagem_url } = body;
        const { rows } = await pool.query(
          `INSERT INTO sgr_itens (nome, tipo, descricao, patrimonio, status, imagem_url)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [nome, tipo, descricao || null, patrimonio || null, status || "ativo", imagem_url || null]
        );
        return respond(201, rows);
      }
      if (method === "PATCH" && id) {
        const fields = ["nome", "tipo", "descricao", "patrimonio", "status", "imagem_url"];
        const sets = [];
        const vals = [];
        fields.forEach((f) => {
          if (body[f] !== undefined) {
            vals.push(body[f]);
            sets.push(`${f} = $${vals.length}`);
          }
        });
        if (!sets.length) return respond(400, { error: "Nenhum campo para atualizar." });
        vals.push(id);
        const { rows } = await pool.query(
          `UPDATE sgr_itens SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING *`,
          vals
        );
        return respond(200, rows);
      }
      if (method === "DELETE" && id) {
        const { rowCount } = await pool.query("DELETE FROM sgr_itens WHERE id = $1", [id]);
        if (rowCount === 0) return respond(404, { error: "Equipamento não encontrado." });
        return respond(200, { ok: true, id });
      }
    }

    // /api/professores e /api/professores/:id
    if (resource === "professores") {
      if (method === "POST") {
        const { nome, setor, ativo } = body;
        const { rows } = await pool.query(
          `INSERT INTO sgr_professores (nome, setor, ativo)
           VALUES ($1, $2, $3) RETURNING *`,
          [nome, setor || null, ativo !== false]
        );
        return respond(201, rows);
      }
      if (method === "PATCH" && id) {
        const fields = ["nome", "setor", "ativo"];
        const sets = [];
        const vals = [];
        fields.forEach((f) => {
          if (body[f] !== undefined) {
            vals.push(body[f]);
            sets.push(`${f} = $${vals.length}`);
          }
        });
        if (!sets.length) return respond(400, { error: "Nenhum campo para atualizar." });
        vals.push(id);
        const { rows } = await pool.query(
          `UPDATE sgr_professores SET ${sets.join(", ")} WHERE professor_id = $${vals.length} RETURNING *`,
          vals
        );
        return respond(200, rows);
      }
    }

    // /api/reservas e /api/reservas/:id
    if (resource === "reservas") {
      if (method === "POST") {
        const {
          protocolo, professor_id, professor_nome, professor_setor,
          item_id, uso_data, turno, hora_inicio, hora_fim, destino, finalidade
        } = body;
        const { rows } = await pool.query(
          `INSERT INTO sgr_reservas
           (protocolo, professor_id, professor_nome, professor_setor, item_id, uso_data, turno, hora_inicio, hora_fim, destino, finalidade, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'reservada')
           RETURNING *`,
          [protocolo, professor_id || null, professor_nome, professor_setor || null, item_id, uso_data, turno, hora_inicio, hora_fim, destino, finalidade || null]
        );
        return respond(201, rows);
      }
      if (method === "PATCH" && id) {
        const fields = ["status", "retirada_em", "devolucao_em", "observacao_devolucao"];
        const sets = [];
        const vals = [];
        fields.forEach((f) => {
          if (body[f] !== undefined) {
            vals.push(body[f]);
            sets.push(`${f} = $${vals.length}`);
          }
        });
        if (!sets.length) return respond(400, { error: "Nenhum campo para atualizar." });
        vals.push(id);
        const { rows } = await pool.query(
          `UPDATE sgr_reservas SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING *`,
          vals
        );
        return respond(200, rows);
      }
    }

    return respond(404, { error: `Rota não encontrada: ${method} /api/${rawPath}` });
  } catch (err) {
    console.error("Erro na Netlify Function:", err);
    if (err.code === "23503") {
      return respond(400, { error: "Este equipamento não pode ser excluído pois possui reservas vinculadas a ele. Desative-o em vez de excluir." });
    }
    return respond(500, { error: err.message || "Erro interno no servidor." });
  }
};