const pageSize = 25;
const conversations = 'green_intelligence.assistant_conversations';
const turns = 'green_intelligence.assistant_turns';
const users = 'green_intelligence.users';
const ownerAccount = 'u.id = c.owner_id AND u.role = c.owner_role AND u.active';
const ownerJoin = `JOIN ${users} u ON ${ownerAccount}`;
const owner = 'c.owner_id = $1 AND c.owner_role = $2 AND c.owner_scope = $3';
const visible = `${owner} AND c.deleted_at IS NULL`;
const ownerKey = actor => [actor.id,actor.role,actor.historyScope ?? ''];
const fields = 'c.id::text AS id, c.title, c.version, c.updated_at AS "updatedAt"';
const auditFields = `${fields}, c.created_at AS "createdAt", c.deleted_at AS "deletedAt", c.owner_id AS "ownerId",
  u.username, u.display_name AS "displayName", COALESCE(r.name,c.owner_role) AS "roleName",
  c.deleted_by AS "deletedById", remover.username AS "deletedBy"`;
const auditJoins = `JOIN ${users} u ON u.id = c.owner_id
  LEFT JOIN green_intelligence.roles r ON r.id = c.owner_role
  LEFT JOIN ${users} remover ON remover.id = c.deleted_by`;
const auditSortColumns = ['lower(c.title)','(c.deleted_at IS NULL)','lower(u.display_name)',
  'lower(COALESCE(r.name,c.owner_role))','c.updated_at','c.deleted_at'];
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function fail(status,message) {
  throw Object.assign(new Error(message),{status});
}

function missing() {
  fail(404,'No se encontró esa conversación.');
}

function changed() {
  fail(409,'La conversación cambió en otra pestaña. Revisa el historial antes de volver a enviar.');
}

function heading(question) {
  const characters = [...question.trim().replace(/\s+/g,' ')];
  return characters.length > 80 ? characters.slice(0,80).join('') + '…' : characters.join('');
}

function checkpoint(db,actor,id,requestId) {
  return db.query(`
    SELECT ${fields}, recent.answer -> 'context' AS context,
      previous.sequence AS "previousSequence", previous.question AS "previousQuestion", previous.answer AS "previousAnswer"
    FROM ${conversations} c ${ownerJoin}
    LEFT JOIN ${turns} recent ON recent.conversation_id = c.id AND recent.sequence = c.version
    LEFT JOIN ${turns} previous ON previous.conversation_id = c.id AND previous.request_id = $5
    WHERE ${visible} AND c.id = $4
  `,[...ownerKey(actor),id,requestId]).then(({rows}) => rows[0]);
}

function replay(snapshot,question) {
  if (!snapshot?.previousSequence) return;
  if (snapshot.previousQuestion !== question) fail(409,'El identificador de este mensaje ya se utilizó para otra pregunta.');
  const { id,title,version,updatedAt } = snapshot;
  return { conversation:{id,title,version,updatedAt},
    turn:{ sequence:snapshot.previousSequence,question,answer:snapshot.previousAnswer } };
}

function checkBefore(before) {
  if (before !== undefined && (!Number.isInteger(before) || before < 1 || before > 2147483647)) {
    fail(400,'El cursor del historial no es válido.');
  }
}

const turnPage = cursor => `LEFT JOIN LATERAL (
  SELECT sequence, question, answer FROM ${turns}
  WHERE conversation_id = c.id AND (${cursor}::integer IS NULL OR sequence < ${cursor}::integer)
  ORDER BY sequence DESC LIMIT ${pageSize + 1}
) page ON true`;

function readPage(rows) {
  if (!rows.length) missing();
  const {sequence,question,answer,...conversation} = rows[0];
  const messages = rows.filter(row => row.sequence !== null).slice(0,pageSize).reverse()
    .map(({sequence,question,answer}) => ({sequence,question,answer}));
  return { conversation,messages,before:rows.length > pageSize ? messages[0].sequence : null };
}

export function conversationHistory(pool,transaction) {
  return {
    async list(actor) {
      const { rows } = await pool.query(`SELECT ${fields}
        FROM ${conversations} c ${ownerJoin} WHERE ${visible}
        ORDER BY c.updated_at DESC, c.id`,ownerKey(actor));
      return rows;
    },
    async read(actor,id,before) {
      if (!uuid.test(id)) missing();
      checkBefore(before);
      const { rows } = await pool.query(`
        SELECT ${fields}, page.sequence, page.question, page.answer
        FROM ${conversations} c ${ownerJoin} ${turnPage('$5')}
        WHERE ${visible} AND c.id = $4 ORDER BY page.sequence DESC
      `,[...ownerKey(actor),id,before ?? null]);
      return readPage(rows);
    },
    async remove(actor,id) {
      if (!uuid.test(id)) missing();
      const { rows:[removed] } = await pool.query(`UPDATE ${conversations} c
        SET deleted_at = COALESCE(c.deleted_at,clock_timestamp()), deleted_by = COALESCE(c.deleted_by,u.id)
        FROM ${users} u WHERE ${ownerAccount} AND ${owner} AND c.id = $4
        RETURNING c.id::text AS id, c.deleted_at AS "deletedAt"`,[...ownerKey(actor),id]);
      if (!removed) missing();
      return removed;
    },
    async auditList({ status = 'all', page = 1, order = [] } = {}) {
      if (!['all','active','deleted'].includes(status)) fail(400,'Selecciona un estado de conversación válido.');
      if (!Number.isInteger(page) || page < 1 || (page - 1) * pageSize > 2147483647) {
        fail(400,'La página de auditoría no es válida.');
      }
      if (order.length > auditSortColumns.length || new Set(order.map(item => item.column)).size !== order.length
          || order.some(({column,direction}) => !Number.isInteger(column) || !auditSortColumns[column] || !['asc','desc'].includes(direction))) {
        fail(400,'Selecciona un orden de auditoría válido.');
      }
      const orderBy = order.map(({column,direction}) => `${auditSortColumns[column]} ${direction === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`).join(', ')
        || 'COALESCE(c.deleted_at,c.updated_at) DESC';
      const { rows } = await pool.query(`SELECT ${auditFields}
        FROM ${conversations} c ${auditJoins}
        WHERE $1 = 'all' OR ($1 = 'deleted' AND c.deleted_at IS NOT NULL) OR ($1 = 'active' AND c.deleted_at IS NULL)
        ORDER BY ${orderBy}, c.id LIMIT $2 OFFSET $3`,[status,pageSize + 1,(page - 1) * pageSize]);
      return { conversations:rows.slice(0,pageSize),page,hasMore:rows.length > pageSize };
    },
    async auditRead(id,before) {
      if (!uuid.test(id)) missing();
      checkBefore(before);
      const { rows } = await pool.query(`SELECT ${auditFields}, page.sequence, page.question, page.answer - 'context' AS answer
        FROM ${conversations} c ${auditJoins} ${turnPage('$2')}
        WHERE c.id = $1 ORDER BY page.sequence DESC`,[id,before ?? null]);
      return readPage(rows);
    },
    async append(actor,id,payload,answerQuestion,signal) {
      if (!uuid.test(id)) missing();
      const { message,requestId,version } = payload;
      const question = typeof message === 'string' ? message.replace(/[\u0000-\u001f\u007f]/g,' ').trim() : '';
      if (!question || message.length > 700) fail(400,'Escribe una pregunta de hasta 700 caracteres.');
      if (typeof requestId !== 'string' || !uuid.test(requestId) || !Number.isInteger(version) || version < 0 || version >= 2147483647) {
        fail(400,'La versión o el identificador del mensaje no es válido.');
      }
      const current = await checkpoint(pool,actor,id,requestId);
      const duplicate = replay(current,question);
      if (duplicate) return duplicate;
      if (!current && (version !== 0 || (await pool.query(`SELECT 1 FROM ${conversations} WHERE id = $1`,[id])).rows.length)) missing();
      if ((current?.version ?? 0) !== version) changed();

      const answer = await answerQuestion({ message:question,context:current?.context ?? null });
      return transaction(async client => {
        signal?.throwIfAborted();
        if (!current) {
          await client.query(`INSERT INTO ${conversations} (id,owner_id,owner_role,owner_scope,title)
            SELECT $4, u.id, u.role, $3, $5 FROM green_intelligence.users u WHERE u.id = $1 AND u.role = $2 AND u.active
            ON CONFLICT (id) DO NOTHING`,[...ownerKey(actor),id,heading(question)]);
        }
        const lock = await client.query(`SELECT c.version FROM ${conversations} c ${ownerJoin}
          WHERE ${visible} AND c.id = $4 FOR UPDATE OF c`,[...ownerKey(actor),id]);
        if (!lock.rows.length) missing();
        if (lock.rows[0].version !== version) {
          const result = replay(await checkpoint(client,actor,id,requestId),question);
          if (result) return result;
          changed();
        }
        signal?.throwIfAborted();
        const { rows:[conversation] } = await client.query(`UPDATE ${conversations} c
          SET updated_at = clock_timestamp(), version = c.version + 1 WHERE c.id = $1 RETURNING ${fields}`,[id]);
        await client.query(`INSERT INTO ${turns} (conversation_id,sequence,request_id,question,answer)
          VALUES ($1,$2,$3,$4,$5::jsonb)`,[id,conversation.version,requestId,question,JSON.stringify(answer)]);
        signal?.throwIfAborted();
        return { conversation,turn:{ sequence:conversation.version,question,answer } };
      });
    },
  };
}
