// OpenAPI 3 description of the REST API. Served without a key because it contains no ticket data.
export function openApiSpec(base: string) {
  const err = { description: "Error", content: { "application/json": { schema: { type: "object", properties: { message: { type: "string" } } } } } };
  const id = { name: "id", in: "path", required: true, schema: { type: "integer" } };
  const ticket = {
    type: "object",
    properties: {
      id: { type: "integer" }, subject: { type: "string" },
      status: { type: "string", enum: ["new", "open", "pending", "resolved", "closed"] },
      priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
      type: { type: "string" }, category: { type: "string" }, team: { type: "string", nullable: true },
      assignee: { type: "string", nullable: true }, tags: { type: "array", items: { type: "string" } },
      createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" }, url: { type: "string", nullable: true },
    },
  };
  const sec = [{ ApiKey: [] }, { Bearer: [] }];
  const ok = (schema: object, description = "OK") => ({ "200": { description, content: { "application/json": { schema } } }, "401": err });
  return {
    openapi: "3.0.3",
    info: { title: "Ctrl-Alt Help Desk API", version: "1", description: "Create, read, update and comment on tickets. Send your API key in the X-API-Key header, or as a Bearer token. The key works for everything except this description." },
    servers: [{ url: base }],
    components: { securitySchemes: { ApiKey: { type: "apiKey", in: "header", name: "X-API-Key" }, Bearer: { type: "http", scheme: "bearer" } }, schemas: { Ticket: ticket } },
    paths: {
      "/api/v1/tickets": {
        get: { summary: "List tickets", description: "Newest activity first. Tickets flagged CJIS and merged tickets are left out.", security: sec,
          parameters: [
            { name: "status", in: "query", schema: { type: "string", enum: ["new", "open", "pending", "resolved", "closed", "open_all"] }, description: "open_all means every ticket that is not resolved or closed" },
            { name: "priority", in: "query", schema: { type: "string" } }, { name: "tag", in: "query", schema: { type: "string" } },
            { name: "updatedSince", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "limit", in: "query", schema: { type: "integer", default: 50, maximum: 200 } }, { name: "offset", in: "query", schema: { type: "integer", default: 0 } }],
          responses: ok({ type: "object", properties: { total: { type: "integer" }, tickets: { type: "array", items: { $ref: "#/components/schemas/Ticket" } } } }) },
        post: { summary: "Create a ticket", security: sec,
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["subject", "requesterEmail"], properties: {
            subject: { type: "string" }, description: { type: "string" }, requesterEmail: { type: "string" }, requesterName: { type: "string" },
            priority: { type: "string" }, category: { type: "string" }, assetTag: { type: "string" },
            tags: { type: "array", items: { type: "string" } }, customFields: { type: "object", additionalProperties: true } } } } } },
          responses: { "201": { description: "Created. The body holds the ticket, its web address and the requester status link." }, "400": err, "401": err } },
      },
      "/api/v1/tickets/{id}": {
        get: { summary: "Read a ticket", security: sec, parameters: [id], responses: ok({ type: "object" }) },
        patch: { summary: "Update a ticket", description: "Send only what changes. Setting tags replaces the whole list. Setting a custom field to null clears it.", security: sec, parameters: [id],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: {
            status: { type: "string" }, priority: { type: "string" }, category: { type: "string" }, team: { type: "string" }, assigneeId: { type: "integer", nullable: true },
            tags: { type: "array", items: { type: "string" } }, customFields: { type: "object", additionalProperties: true } } } } } },
          responses: { ...ok({ $ref: "#/components/schemas/Ticket" }), "400": err, "404": err, "409": err } },
      },
      "/api/v1/tickets/{id}/details": { get: { summary: "Tags, custom fields and parent and child links", security: sec, parameters: [id], responses: ok({ type: "object" }) } },
      "/api/v1/tickets/{id}/comments": {
        post: { summary: "Add a note or reply", security: sec, parameters: [id],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["body"], properties: { body: { type: "string" }, internal: { type: "boolean", default: true }, author: { type: "string" } } } } } },
          responses: { "201": { description: "Created" }, "401": err, "404": err } },
      },
      "/api/v1/tags": { get: { summary: "All tags with counts", security: sec, responses: ok({ type: "array", items: { type: "object" } }) } },
      "/api/v1/custom-fields": { get: { summary: "Custom field definitions", security: sec, responses: ok({ type: "array", items: { type: "object" } }) } },
    },
    "x-webhooks": {
      description: "Webhooks are set up under Settings, Webhooks. Each call is a POST with a JSON body and the headers X-Helpdesk-Event, X-Helpdesk-Delivery, X-Helpdesk-Timestamp and X-Helpdesk-Signature (sha256= plus the hex HMAC SHA-256 of timestamp, a dot, then the raw body, using your signing secret).",
      events: ["ticket.created", "ticket.status_changed", "ticket.assigned", "ticket.priority_changed", "ticket.commented"],
    },
  };
}
