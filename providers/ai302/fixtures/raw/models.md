# Models（列出模型）

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /v1/models:
    get:
      summary: Models（列出模型）
      deprecated: false
      description: |+
        列出当前可用的模型，并提供有关每个模型的价格。

      tags:
        - 语言大模型/列出模型
      parameters:
        - name: llm
          in: query
          description: 1为llm模型列表，0为非llm模型列表，不传则为所有模型
          required: false
          example: "1"
          schema:
            type: string
        - name: include_custom_models
          in: query
          description: 1返回自定义模型，不传或者其他值则为正常模型
          required: false
          example: "1"
          schema:
            type: string
        - name: Authorization
          in: header
          description: ""
          required: false
          example: Bearer {{YOUR_API_KEY}}
          schema:
            type: string
      responses:
        "200":
          description: ""
          content:
            application/json:
              schema:
                type: object
                properties:
                  data:
                    type: array
                    items:
                      type: object
                      properties:
                        id:
                          type: string
                        object:
                          type: string
                      required:
                        - id
                        - object
                      x-apifox-orders:
                        - id
                        - object
                  object:
                    type: string
                required:
                  - data
                  - object
                x-apifox-orders:
                  - data
                  - object
              example:
                data:
                  - id: model-id-0
                    object: model
                  - id: model-id-1
                    object: model
                  - id: model-id-2
                    object: model
                object: list
          headers: {}
          x-apifox-name: List models
      security: []
      x-apifox-folder: 语言大模型/列出模型
      x-apifox-status: released
      x-run-in-apifox: https://app.apifox.com/web/project/4012774/apis/api-147522038-run
components:
  schemas: {}
  securitySchemes:
    apiKeyAuth:
      type: apikey
      in: header
      name: Authorization
    BearerAuth:
      type: jwt
      scheme: bearer
      bearerFormat: JWT
      description: 使用火山方舟 API Key 进行认证
servers:
  - url: https://api.302.ai
    description: 海外环境
  - url: https://api.302ai.com
    description: 国内环境2
security: []
```
