const axios = require('axios');
const {
  ListToolsRequestSchema,
  CallToolRequestSchema
} = require('@modelcontextprotocol/sdk/types.js');

const { getValidToken } = require('./auth-manager');

//const API_HOST = 'https://studioapi.bluebeam.com/publicapi';
const API_HOST= 'https://api.bluebeam.com/publicapi'
const CLIENT_ID= process.env.BLUEBEAM_CLIENT_ID;

if (!CLIENT_ID) {
  throw new Error('BLUEBEAM_CLIENT_ID environment variable is required');
}

/**
 * Removes undefined and null values from a parameters object so that
 * axios does not serialize them as empty query string entries.
 */
const cleanParams = (obj = {}) =>
  Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)
  );

/**
 * Logs an outbound Bluebeam API request in a consistent format so we can
 * see exactly what URL, params, and (sanitized) headers were sent. Used by
 * every tool handler immediately before its axios call.
 */
const logOutbound = (method, url, params) => {
  console.log(
    `[bluebeam] ${method} ${url} params: ${JSON.stringify(params || {})}`
  );
};

/**
 * Builds a detailed, log-friendly error message from an axios error,
 * including the status code, the request URL, and the response body
 * when available. Falls back to a plain message for non-HTTP errors.
 */
const formatAxiosError = (e) => {
  let errorMessage = `Error: ${e.message}`;

  if (e.response) {
    errorMessage += `\nStatus: ${e.response.status} ${e.response.statusText || ''}`.trim();
    errorMessage += `\nURL: ${e.config?.method?.toUpperCase()} ${e.config?.url}`;
    if (e.config?.params) {
      errorMessage += `\nRequest params: ${JSON.stringify(e.config.params)}`;
    }
    if (e.response.data) {
      const body = typeof e.response.data === 'string'
        ? e.response.data
        : JSON.stringify(e.response.data, null, 2);
      errorMessage += `\nResponse body: ${body}`;
    }
  } else if (e.request) {
    errorMessage += `\nNo response received from ${e.config?.url}`;
  }

  return errorMessage;
};

/**
 * Tool schema definitions exposed to Model Context Protocol clients.
 * Each entry describes one Bluebeam Studio API operation the server supports.
 */
const TOOL_DEFINITIONS = [
  {
    name: 'get_sessions',
    description: 'List all Bluebeam Studio sessions the authenticated user owns or is attending',
    inputSchema: {
      type: 'object',
      properties: {
        orderby: { type: 'string', description: 'Field to order results by' },
        offset: { type: 'integer', description: 'Number of records to skip for pagination' },
        limit: { type: 'integer', description: 'Maximum number of records to return' },
        includeDeleted: { type: 'boolean', description: 'Whether to include deleted sessions' },
        ownedOrAttending: {
          type: 'string',
          enum: ['owned', 'Attending'],
          description: "Filter by ownership. Must be exactly 'Owned' or 'Attending' (case-sensitive). Omit to return both."
        }
      }
    }
  },
  {
    name: 'create_session',
    description: 'Create a new Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        Name: { type: 'string', description: 'The name of the session' },
        Notification: { type: 'boolean', description: 'Subscribe to email notifications' },
        Restricted: { type: 'boolean', description: 'Whether the session is restricted' },
        SessionEndDate: { type: 'string', description: 'End date in ISO 8601 format' },
        DefaultPermissions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              Allow: { type: 'string', enum: ['Allow', 'Deny', 'Default'] },
              Type: { type: 'string', enum: ['SaveCopy', 'PrintCopy', 'Markup', 'AddDocuments', 'FullControl', 'MarkupAlert'] }
            }
          },
          description: 'Default permissions for the session'
        }
      },
      required: ['Name']
    }
  },
  {
    name: 'get_session',
    description: 'Get metadata for a specific Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'update_session',
    description: 'Update an existing Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        Name: { type: 'string', description: 'The new name of the session' },
        Notification: { type: 'boolean', description: 'Subscribe to email notifications' },
        OwnerEmailOrId: { type: 'string', description: 'The email or ID of the new owner' },
        Restricted: { type: 'boolean', description: 'Whether the session is restricted' },
        SessionEndDate: { type: 'string', description: 'End date in ISO 8601 format' },
        Status: { type: 'string', enum: ['Active', 'Archived', 'Finalizing'], description: 'The status of the session' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'delete_session',
    description: 'Delete a Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'get_session_activities',
    description: 'Get all activities (chat/logs) for a specific Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        offset: { type: 'integer', description: 'Number of records to skip' },
        limit: { type: 'integer', description: 'Maximum number of records to return' },
        reverse: { type: 'boolean', description: 'Whether to return results in reverse order' },
        afterId: { type: 'integer', description: 'Return activities after this ID (cannot be used with offset)' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'create_session_activity',
    description: 'Create a new activity (chat message) in a Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        Message: { type: 'string', description: 'The chat message content' }
      },
      required: ['sessionId', 'Message']
    }
  },
  {
    name: 'get_session_activity',
    description: 'Get details for a specific Studio session activity',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        activityId: { type: 'integer', description: 'The ID of the activity' }
      },
      required: ['sessionId', 'activityId']
    }
  },
  {
    name: 'get_session_docs',
    description: 'List documents (files) within a specified Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        offset: { type: 'integer', description: 'Number of records to skip for pagination' },
        limit: { type: 'integer', description: 'Maximum number of records to return' },
        includeDeleted: { type: 'boolean', description: 'Whether to include deleted files' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'create_session_file_metadata',
    description: 'Step 1/3: Create metadata for a new Studio Session file to get an upload URL',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        Name: { type: 'string', description: 'The name of the file' },
        Source: { type: 'string', description: 'The source of the file' },
        CRC: { type: 'string', description: 'CRC checksum (optional)' },
        Size: { type: 'integer', description: 'File size in bytes (optional)' }
      },
      required: ['sessionId', 'Name', 'Source']
    }
  },
  {
    name: 'get_session_file',
    description: 'Get metadata and download URL for a specific Studio Session file',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' },
        includeFinalized: { type: 'boolean', description: 'Whether to include finalized files' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'delete_session_file',
    description: 'Delete a specific file from a Studio Session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'confirm_session_file_upload',
    description: 'Step 3/3: Confirm a Studio Session file upload after the binary has been sent to AWS',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'checkin_session_file',
    description: 'Update a Studio Project copy with changes made in the Studio Session (only for checked-out files)',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' },
        Comment: { type: 'string', description: 'Check-in comment' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'start_session_file_snapshot',
    description: 'Start a snapshot job for a Studio Session document',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'get_session_file_snapshot',
    description: 'Get status and metadata for a Studio Session document snapshot job',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'string', description: 'The file ID' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'get_session_users',
    description: 'Get all users in a Studio Session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        offset: { type: 'integer', description: 'Number of records to skip' },
        limit: { type: 'integer', description: 'Maximum number of records to return' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'add_session_user',
    description: 'Add/Invite a user to a Studio Session by email',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        Email: { type: 'string', description: 'The email of the user to invite' },
        Message: { type: 'string', description: 'Optional invitation message' },
        SendEmail: { type: 'boolean', description: 'Whether to send an email notification' }
      },
      required: ['sessionId', 'Email']
    }
  },
  {
    name: 'get_session_user',
    description: 'Get details for a single user in a Studio Session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'integer', description: 'The user ID' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'update_session_user',
    description: 'Update a user in a Studio Session (e.g., change RestrictedStatus)',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        id: { type: 'integer', description: 'The user ID (use 0 for current user)' },
        RestrictedStatus: { type: 'string', enum: ['Allow', 'Deny', 'Pending'], description: 'The restriction status' },
        StatusMessage: { type: 'string', description: 'Custom status message' }
      },
      required: ['sessionId', 'id']
    }
  },
  {
    name: 'get_session_user_permissions',
    description: 'Get permissions for a specific user in a Studio Session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        userId: { type: 'string', description: 'The user ID' }
      },
      required: ['sessionId', 'userId']
    }
  },
 {
   name: 'update_session_user_permissions',
   description: 'Update permissions for a specific user in a Studio Session',
   inputSchema: {
     type: 'object',
     properties: {
       sessionId: { type: 'string', description: 'The Studio session ID' },
       userId: { type: 'string', description: 'The user ID' },
       Allow: { type: 'string', enum: ['Allow', 'Deny', 'Default'], description: 'Permission allowance' },
       Type: { type: 'string', enum: ['SaveCopy', 'PrintCopy', 'Markup', 'AddDocuments', 'FullControl', 'MarkupAlert'], description: 'Permission type' }
     },
     required: ['sessionId', 'userId', 'Allow', 'Type']
   }
 },
  {
    name: 'get_session_permissions',
    description: 'Get the general permissions for a Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'update_session_permissions',
    description: 'Update the general permissions for a Bluebeam Studio session',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        Allow: { type: 'string', enum: ['Allow', 'Deny', 'Default'], description: 'Permission allowance' },
        Type: { type: 'string', enum: ['SaveCopy', 'PrintCopy', 'Markup', 'AddDocuments', 'FullControl', 'MarkupAlert'], description: 'Permission type' }
      },
      required: ['sessionId', 'Allow', 'Type']
    }
  },
  {
    name: 'get_doc_markups',
    description: 'List all markups on a specific session document',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        docId: { type: 'string', description: 'The file (document) ID within the session' }
      },
      required: ['sessionId', 'docId']
    }
  },
  {
    name: 'update_doc_markup_status',
    description: 'Update the status of a specific markup on a session document',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        docId: { type: 'string', description: 'The file (document) ID within the session' },
        markupId: { type: 'string', description: 'The ID of the markup' },
        Model: { type: 'string', description: 'The status model' },
        State: { type: 'string', description: 'The status state' }
      },
      required: ['sessionId', 'docId', 'markupId', 'Model', 'State']
    }
  },
 {
    name: 'get_doc_comments',
    description: 'Return a detailed list of markups (comments) on a specific session document',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        docId: { type: 'string', description: 'The file (document) ID within the session' },
        offset: { type: 'integer', description: 'Number of records to skip for pagination' },
        limit: { type: 'integer', description: 'Maximum number of records to return' }
      },
      required: ['sessionId', 'docId']
    }
  },
  {
    name: 'get_doc_comment_statuses',
    description: 'Return the list of valid statuses for markups on a session document',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The Studio session ID' },
        docId: { type: 'string', description: 'The file (document) ID within the session' }
      },
      required: ['sessionId', 'docId']
    }
  }
];

/**
 * Dispatch table mapping a tool name to the function that executes it.
 * Each handler receives the tool arguments and the Authorization headers
 * object, and returns the raw axios response data.
 */
const TOOL_HANDLERS = {
  get_sessions: async (args, headers) => {
    const { orderby, offset, limit, includeDeleted, ownedOrAttending } = args;
    const url = `${API_HOST}/v1/sessions`;
    const params = cleanParams({ orderby, offset, limit, includeDeleted, ownedOrAttending });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  create_session: async (args, headers) => {
    const url = `${API_HOST}/v1/sessions`;
    const body = cleanParams(args);
    logOutbound('POST', url, body);
    const res = await axios.post(url, body, { headers });
    return res.data;
  },

  get_session: async (args, headers) => {
    const { sessionId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  update_session: async (args, headers) => {
    const { sessionId, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}`;
    const payload = cleanParams(body);
    logOutbound('PUT', url, payload);
    const res = await axios.put(url, payload, { headers });
    return res.data;
  },

  delete_session: async (args, headers) => {
    const { sessionId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}`;
    logOutbound('DELETE', url, {});
    const res = await axios.delete(url, { headers });
    return res.data;
  },

  get_session_activities: async (args, headers) => {
    const { sessionId, offset, limit, reverse, afterId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/activities`;
    const params = cleanParams({ offset, limit, reverse, afterId });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  create_session_activity: async (args, headers) => {
    const { sessionId, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/activities`;
    const payload = cleanParams(body);
    logOutbound('POST', url, payload);
    const res = await axios.post(url, payload, { headers });
    return res.data;
  },

  get_session_activity: async (args, headers) => {
    const { sessionId, activityId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/activities/${activityId}`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  get_session_docs: async (args, headers) => {
    const { sessionId, offset, limit, includeDeleted } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files`;
    const params = cleanParams({ offset, limit, includeDeleted });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  create_session_file_metadata: async (args, headers) => {
    const { sessionId, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files`;
    const payload = cleanParams(body);
    logOutbound('POST', url, payload);
    const res = await axios.post(url, payload, { headers });
    return res.data;
  },

  get_session_file: async (args, headers) => {
    const { sessionId, id, includeFinalized } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}`;
    const params = cleanParams({ includeFinalized });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  delete_session_file: async (args, headers) => {
    const { sessionId, id } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}`;
    logOutbound('DELETE', url, {});
    const res = await axios.delete(url, { headers });
    return res.data;
  },

  confirm_session_file_upload: async (args, headers) => {
    const { sessionId, id } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}/confirm-upload`;
    logOutbound('POST', url, {});
    const res = await axios.post(url, {}, { headers });
    return res.data;
  },

  checkin_session_file: async (args, headers) => {
    const { sessionId, id, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}/checkin`;
    const payload = cleanParams(body);
    logOutbound('POST', url, payload);
    const res = await axios.post(url, payload, { headers });
    return res.data;
  },

  start_session_file_snapshot: async (args, headers) => {
    const { sessionId, id } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}/snapshot`;
    logOutbound('POST', url, {});
    const res = await axios.post(url, {}, { headers });
    return res.data;
  },

  get_session_file_snapshot: async (args, headers) => {
    const { sessionId, id } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/files/${id}/snapshot`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  get_session_users: async (args, headers) => {
    const { sessionId, offset, limit } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/users`;
    const params = cleanParams({ offset, limit });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  add_session_user: async (args, headers) => {
    const { sessionId, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/users`;
    const payload = cleanParams(body);
    logOutbound('POST', url, payload);
    const res = await axios.post(url, payload, { headers });
    return res.data;
  },

  get_session_user: async (args, headers) => {
    const { sessionId, id } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/users/${id}`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  update_session_user: async (args, headers) => {
    const { sessionId, id, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/users/${id}`;
    const payload = cleanParams(body);
    logOutbound('PUT', url, payload);
    const res = await axios.put(url, payload, { headers });
    return res.data;
  },

  get_session_user_permissions: async (args, headers) => {
    const { sessionId, userId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/users/${userId}/permissions`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

 update_session_user_permissions: async (args, headers) => {
   const { sessionId, userId, ...body } = args; // Extract path params, keep the rest as body
   const url = `${API_HOST}/v1/sessions/${sessionId}/users/${userId}/permissions`;
   const payload = cleanParams(body); // Sends { Allow: '...', Type: '...' }
   logOutbound('PUT', url, payload);
   const res = await axios.put(url, payload, { headers });
   return res.data;
 },

  get_session_permissions: async (args, headers) => {
    const { sessionId } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/permissions`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  update_session_permissions: async (args, headers) => {
    const { sessionId, ...body } = args;
    const url = `${API_HOST}/v1/sessions/${sessionId}/permissions`;
    const payload = cleanParams(body);
    logOutbound('PUT', url, payload);
    const res = await axios.put(url, payload, { headers });
    return res.data;
  },

  get_doc_markups: async (args, headers) => {
    const { sessionId, docId } = args;
    const url = `${API_HOST}/v2/sessions/${sessionId}/files/${docId}/markups`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  },

  update_doc_markup_status: async (args, headers) => {
    const { sessionId, docId, markupId, ...body } = args;
    const url = `${API_HOST}/v2/sessions/${sessionId}/files/${docId}/markups/${markupId}/status`;
    const payload = cleanParams(body);
    logOutbound('PUT', url, payload);
    const res = await axios.put(url, payload, { headers });
    return res.data;
  },

  get_doc_comments: async (args, headers) => {
    const { sessionId, docId, offset, limit } = args;
    const url = `${API_HOST}/v2/sessions/${sessionId}/files/${docId}/markups/details`;
    const params = cleanParams({ offset, limit });
    logOutbound('GET', url, params);
    const res = await axios.get(url, { headers, params });
    return res.data;
  },

  get_doc_comment_statuses: async (args, headers) => {
    const { sessionId, docId } = args;
    const url = `${API_HOST}/v2/sessions/${sessionId}/files/${docId}/statuses`;
    logOutbound('GET', url, {});
    const res = await axios.get(url, { headers });
    return res.data;
  }
};

/**
 * Registers the ListTools and CallTool request handlers on a given
 * Model Context Protocol Server instance. This is the single entry
 * point the transport layer uses to wire tools into a server.
 */
function registerHandlers(server) {
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = request.params.arguments || {};
    console.log(`[tool] ${toolName} args: ${JSON.stringify(args)}`);

    const handler = TOOL_HANDLERS[toolName];

    if (!handler) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
        isError: true
      };
    }

    try {
      const token = await getValidToken();
      const headers = { Authorization: `Bearer ${token}`,
			client_id: CLIENT_ID
		      };
      const data = await handler(args, headers);
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    } catch (e) {
      const errorMessage = formatAxiosError(e);
      console.error('[Bluebeam MCP] Tool call failed:', errorMessage);
      return {
        content: [{ type: 'text', text: errorMessage }],
        isError: true
      };
    }
  });
}

module.exports = { registerHandlers };
