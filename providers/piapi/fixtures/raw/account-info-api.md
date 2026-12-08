# PiAPI Account Info

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ''
  description: ''
  version: 1.0.0
paths:
  /account/info:
    get:
      summary: PiAPI Account Info
      deprecated: false
      description: >-
        Use the following endpoint to retrieve information such as account_name,
        account_id, remaining credits based on an API KEY.

        `equivalent_in_usd`stands for the actually valid balance value in US
        dollar.
      tags:
        - Endpoints/PiAPI Account Management
      parameters:
        - name: x-api-key
          in: header
          description: you piapi key
          required: true
          example: ''
          schema:
            type: string
      responses:
        '200':
          description: ''
          content:
            application/json:
              schema:
                type: object
                properties: {}
          headers: {}
          x-apidog-name: Success
      security: []
      x-apidog-folder: Endpoints/PiAPI Account Management
      x-apidog-status: released
      x-run-in-apidog: https://app.apidog.com/web/project/675356/apis/api-11207240-run
components:
  schemas: {}
  securitySchemes: {}
servers:
  - url: https://api.piapi.ai
    description: Develop Env
security: []

```
