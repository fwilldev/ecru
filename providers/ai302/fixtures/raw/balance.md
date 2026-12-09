# Balance（账户余额）

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /dashboard/balance:
    get:
      summary: Balance（账户余额）
      deprecated: false
      description: >-
        获取对应302.AI账户的余额

        此接口需要开对应API KEY的权限


        ![image.png](https://api.apifox.com/api/v1/projects/4012774/resources/521527/image-preview)



        **价格：免费**
      tags:
        - 信息处理/302.AI/管理后台
      parameters:
        - name: Authorization
          in: header
          description: ""
          required: true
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
                    type: object
                    properties:
                      balance:
                        type: string
                    required:
                      - balance
                    x-apifox-orders:
                      - balance
                required:
                  - data
                x-apifox-orders:
                  - data
          headers: {}
          x-apifox-name: 成功
      security: []
      x-apifox-folder: 信息处理/302.AI/管理后台
      x-apifox-status: released
      x-run-in-apifox: https://app.apifox.com/web/project/4012774/apis/api-262796252-run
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
