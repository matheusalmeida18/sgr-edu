require('dotenv').config();
const express = require('express');
const path = require('path');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

function gerarProtocolo() {
  const d = new Date();
  const y = String(d.getFullYear()).slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `SGR-${y}${m}${day}-${rand}`;
}

// 1. Listar todos os dados
app.get('/api/dados', async (req, res) => {
  try {
    const [itens, professores, reservas, reservaItens, espacos, espacoDias, tipos, devolucoes] = await Promise.all([
      pool.query('SELECT * FROM sgr_itens ORDER BY nome'),
      pool.query('SELECT * FROM sgr_professores ORDER BY nome'),
      pool.query('SELECT * FROM sgr_reservas ORDER BY uso_data DESC, created_at DESC'),
      pool.query('SELECT * FROM sgr_reserva_itens'),
      pool.query('SELECT * FROM sgr_espacos'),
      pool.query('SELECT * FROM sgr_espaco_dias ORDER BY dia_semana'),
      pool.query('SELECT * FROM tipos_item ORDER BY ordem'),
      pool.query('SELECT * FROM sgr_devolucoes ORDER BY criado_em DESC')
    ]);
    res.json({
      itens: itens.rows,
      professores: professores.rows,
      reservas: reservas.rows,
      reservaItens: reservaItens.rows,
      espacos: espacos.rows,
      espacoDias: espacoDias.rows,
      tipos: tipos.rows,
      devolucoes: devolucoes.rows
    });
  } catch (err) {
    console.error('ERRO GET /api/dados:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 2. Equipamentos (criar / atualizar / excluir)
app.post('/api/itens', async (req, res) => {
  try {
    const { nome, tipo, descricao, patrimonio, status, imagem_url } = req.body;
    const { rows } = await pool.query(
      `INSERT INTO sgr_itens (id, nome, tipo, descricao, patrimonio, status, imagem_url)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING *`,
      [nome, tipo, descricao || null, patrimonio || null, status || 'ativo', imagem_url || null]
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/itens/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, tipo, descricao, patrimonio, status, imagem_url } = req.body;
    const fields = [];
    const vals = [];
    let i = 1;
    for (const [k, v] of Object.entries({ nome, tipo, descricao, patrimonio, status, imagem_url })) {
      if (v !== undefined) {
        fields.push(`${k}=$${i++}`);
        vals.push(v);
      }
    }
    if (!fields.length) return res.status(400).json({ error: 'Nada para atualizar' });
    vals.push(id);
    const { rows } = await pool.query(
      `UPDATE sgr_itens SET ${fields.join(', ')} WHERE id=$${i} RETURNING *`,
      vals
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/itens/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM sgr_reserva_itens WHERE item_id = $1', [id]);
    const { rows } = await pool.query('DELETE FROM sgr_itens WHERE id = $1 RETURNING *', [id]);
    res.json(rows[0] || { ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
app.delete("/api/itens/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { rowCount } = await pool.query("DELETE FROM sgr_itens WHERE id = $1", [id]);
    if (rowCount === 0) {
      return res.status(404).json({ error: "Equipamento não encontrado." });
    }
    res.json({ ok: true, id });
  } catch (err) {
    console.error("Erro ao excluir item:", err);
    if (err.code === "23503") {
      return res.status(400).json({ error: "Este equipamento não pode ser excluído pois possui reservas vinculadas a ele. Desative-o em vez de excluir." });
    }
    res.status(500).json({ error: "Erro ao excluir equipamento no banco de dados." });
  }
});
// 3. Professores (criar / atualizar)
app.post('/api/professores', async (req, res) => {
  try {
    const { nome, matricula, setor, ativo } = req.body;
    const { rows } = await pool.query(
      `INSERT INTO sgr_professores (professor_id, nome, matricula, setor, ativo)
       VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING *`,
      [nome, matricula || null, setor || null, ativo !== false]
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/professores/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, matricula, setor, ativo } = req.body;
    const fields = [];
    const vals = [];
    let i = 1;
    for (const [k, v] of Object.entries({ nome, matricula, setor, ativo })) {
      if (v !== undefined) {
        fields.push(`${k}=$${i++}`);
        vals.push(v);
      }
    }
    if (!fields.length) return res.status(400).json({ error: 'Nada para atualizar' });
    vals.push(id);
    const { rows } = await pool.query(
      `UPDATE sgr_professores SET ${fields.join(', ')} WHERE professor_id=$${i} RETURNING *`,
      vals
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Reservas (criar / atualizar status e observação de devolução / buscar por protocolo / excluir)
app.get('/api/reservas/protocolo/:proto', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.*, ri.item_id, ri.item_nome
       FROM sgr_reservas r
       LEFT JOIN sgr_reserva_itens ri ON ri.reserva_id = r.id
       WHERE UPPER(r.protocolo) = UPPER($1)`,
      [req.params.proto]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/reservas', async (req, res) => {
  try {
    const {
      professor_id, professor_nome, professor_setor, professor_matricula,
      item_id, uso_data, turno, hora_inicio, hora_fim, destino, finalidade
    } = req.body;
    const protocolo = req.body.protocolo || gerarProtocolo();
    const { rows } = await pool.query(
      `INSERT INTO sgr_reservas
       (protocolo, professor_id, professor_nome, professor_setor, professor_matricula, uso_data, turno, hora_inicio, hora_fim, destino, finalidade, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'reservada') RETURNING *`,
      [protocolo, professor_id || null, professor_nome, professor_setor || null, professor_matricula || null, uso_data, turno, hora_inicio, hora_fim, destino, finalidade || null]
    );
    const reserva = rows[0];
    if (item_id) {
      const itRes = await pool.query('SELECT nome, patrimonio, tipo FROM sgr_itens WHERE id=$1', [item_id]);
      const it = itRes.rows[0] || {};
      await pool.query(
        `INSERT INTO sgr_reserva_itens (reserva_id, item_id, item_nome, item_patrimonio, item_tipo)
         VALUES ($1,$2,$3,$4,$5)`,
        [reserva.id, item_id, it.nome || null, it.patrimonio || null, it.tipo || null]
      );
      reserva.item_id = item_id;
    }
    res.json(reserva);
  } catch (err) {
    console.error('ERRO POST /api/reservas:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/reservas/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, devolucao_em, observacao_devolucao } = req.body;
    const retEm = status === 'em_uso' ? new Date().toISOString() : null;
    const devEm = status === 'devolvida' ? (devolucao_em || new Date().toISOString()) : null;
    const obs = (observacao_devolucao && observacao_devolucao.trim()) ? observacao_devolucao.trim() : null;

    const { rows } = await pool.query(
      `UPDATE sgr_reservas
       SET status = $1,
           retirada_em = COALESCE($2, retirada_em),
           devolucao_em = COALESCE($3, devolucao_em),
           observacao_devolucao = COALESCE($4, observacao_devolucao)
       WHERE id = $5 RETURNING *`,
      [status, retEm, devEm, obs, id]
    );
    res.json(rows[0] || { ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/reservas/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM sgr_reserva_itens WHERE reserva_id = $1', [id]);
    const { rows } = await pool.query('DELETE FROM sgr_reservas WHERE id = $1 RETURNING *', [id]);
    res.json(rows[0] || { ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`SGR-Edu rodando em http://localhost:${PORT}`));