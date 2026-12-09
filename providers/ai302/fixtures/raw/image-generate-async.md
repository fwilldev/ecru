# 图片异步生成（302格式）

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /302/v2/image/generate:
    post:
      summary: 图片异步生成（302格式）
      deprecated: false
      description: |-
        支持application/json与multipart/form-data两种方式传参

        **价格：依据对应图片模型进行收费**

        **模型列表**
        https://kdocs.cn/l/ctevU0zBlQlF
      tags:
        - 图片生成/通用接口/302格式（V2版本）
      parameters:
        - name: webhook
          in: query
          description: 用户的webhook接收接口url， webhook会默认开启异步模式
          required: false
          schema:
            type: string
        - name: run_async
          in: query
          description: 是否开启异步模式（轮询获取结果），默认不开启异步.；推荐使用异步模式，部分模型生成图片耗时比较久，开启异步可以减少超时问题
          required: false
          example: "true"
          schema:
            type: boolean
            default: false
        - name: Authorization
          in: header
          description: ""
          required: true
          example: Bearer {{YOUR_API_KEY}}
          schema:
            type: string
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                prompt:
                  type: string
                  title: 生成图片的提示词
                model:
                  type: string
                  title: 选择的模型
                  description: 模型列表见文档说明
                height:
                  type: integer
                  title: 生成的图片高度
                  default: 1024
                  description: 部分模型生效
                width:
                  type: integer
                  default: 1024
                  title: 生成的图片宽度
                  description: 部分模型生效
                negative_prompt:
                  type: string
                  title: 负面提示词，不希望图片出现的内容
                  description: 部分模型生效
                aspect_ratio:
                  type: string
                  title: 图像宽高比
                  description: 部分模型生效, 如果aspect_ratio没传但传了宽高，会将宽高自动转换成aspect_ratio
                output_format:
                  type: string
                  title: 输出图片的格式
                  description: 部分模型生效
                  default: png
                image:
                  anyOf:
                    - type: string
                    - type: array
                      items:
                        type: string
                      description: 支持多张图片输入
                  title: 图片
                  description: >-
                    支持上传的二进制文件、可访问的公网链接或者 base64 编码的字符串（必须以 `http` 或
                    `data:image` 开头）
                mask_image:
                  type: string
                  title: 遮罩图片
                  description: >-
                    支持上传的二进制文件、可访问的公网链接或者 base64 编码的字符串（必须以 `http` 或
                    `data:image` 开头）
              x-apifox-orders:
                - prompt
                - model
                - height
                - width
                - negative_prompt
                - aspect_ratio
                - output_format
                - image
                - mask_image
              required:
                - prompt
                - model
            example:
              prompt: sky city
              model: flux-kontext-max-t2i
      responses:
        "200":
          description: ""
          content:
            application/json:
              schema:
                type: object
                properties:
                  task_id:
                    type: string
                    title: 任务id
                  status:
                    type: string
                    title: 任务状态
                  created_at:
                    type: string
                    title: 任务创建时间
                required:
                  - task_id
                  - status
                  - created_at
                x-apifox-orders:
                  - task_id
                  - status
                  - created_at
              example:
                task_id: b301c57b-f81f-4bd2-a2e7-dd080d60ea1b
                status: pending
                created_at: "2025-08-18T11:25:34.541743Z"
          headers: {}
          x-apifox-name: 成功
      security: []
      x-apifox-folder: 图片生成/通用接口/302格式（V2版本）
      x-apifox-status: released
      x-run-in-apifox: https://app.apifox.com/web/project/4012774/apis/api-337661604-run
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
