# 创建视频生成任务

## OpenAPI Specification

```yaml
openapi: 3.0.1
info:
  title: ""
  description: ""
  version: 1.0.0
paths:
  /302/v2/video/create:
    post:
      summary: 创建视频生成任务
      deprecated: false
      description: |
        模型列表与各模型支持的功能请参考文档：  
        https://kdocs.cn/l/csVggsGSdgkp

        > 为获取**最新**模型与能力信息，请优先使用接口：**获取视频模型信息列表**。

        ---

        ## 模型名称兼容规则

        - **分隔符兼容**：模型名支持使用 `-`（中划线）或 `_`（下划线）。
        - **大小写不敏感**：传入模型名不区分大小写。
        - **兼容旧版命名**：仍兼容旧版模型命名风格。
        - **后缀兼容**：支持在模型名后追加以下后缀（用于旧调用习惯兼容）：  
          `-t2v` / `-i2v` / `-v2v`  
          即使继续使用旧名称，也不会报错。

        ---

        ## 任务类型识别逻辑（无需强制依赖模型后缀）

        服务端会根据请求参数自动判断生成类型：

        - 若包含 `image` / `end_image` 字段：判定为**图片生成视频（I2V）**
        - 若包含 `video` 字段：判定为**视频生成视频（V2V）**
        - 其他情况：通常判定为**文生视频（T2V）**（以实际接口规则为准）

        ---

        ## Webhook 回调支持

        - 支持配置 **webhook**，在视频任务**成功 / 失败**时推送结果。
        - 若在后台自动轮询任务期间因 **API Key 不可用**导致任务查询失败：
          - webhook 仍会推送**失败状态**结果；
          - 当 API Key 恢复可用后，你仍可**手动调用任务查询接口**继续获取任务结果。

        ---

        ## 请求 Content-Type 支持

        接口请求支持以下两种 `Content-Type`：

        - `application/json`
        - `multipart/form-data`

        ---

        ## 媒体参数传递方式说明

        ### 图片（image / end_image）
        支持以下形式传参：

        - Base64 图片(需要带上信息头; eg: data:{content_type};base64,{base64_str})
        - 公网可访问的图片 URL
        - 文件流（multipart 上传）

        ### 视频（video）
        由于请求参数大小限制：

        - **仅支持使用 URL 链接形式传参**
        - 不支持 base64 / 文件流直传视频
      tags:
        - 视频生成/通用接口/V2版本
      parameters:
        - name: webhook
          in: query
          description: 用户的webhook请求地址，设置之后会自动轮询生成视频的结果，并在成功/失败生成时发送webhook请求
          required: false
          schema:
            type: string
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
                  title: 文本提示词
                image:
                  anyOf:
                    - type: string
                      title: 图片
                    - type: array
                      items:
                        type: string
                      title: 图片列表
                  title: 图片
                  description: 部分模型是支持多图的，具体见文档
                end_image:
                  type: string
                  title: 尾帧
                  description: 部分模型支持传入尾帧图
                video:
                  type: string
                  title: 视频链接
                model:
                  type: string
                  title: 模型名
                negative_prompt:
                  type: string
                  title: 负面提示词
                duration:
                  type: integer
                  title: 时长
                  description: 不同的模型有不同的范围，具体见说明文档
                resolution:
                  type: string
                  title: 清晰度
                  description: 不同的模型有不同的范围，具体见说明文档
                aspect_ratio:
                  type: string
                  title: 画面比例
                  description: 不同的模型有不同的范围，具体见说明文档
                fps:
                  type: string
                  title: 画面帧数
                  description: 部分供应商生效
                "其他模型额外支持的字段具体见文档说明 ":
                  type: string
                  title: https://kdocs.cn/l/csVggsGSdgkp
              x-apifox-orders:
                - model
                - prompt
                - image
                - end_image
                - video
                - negative_prompt
                - duration
                - resolution
                - aspect_ratio
                - fps
                - "其他模型额外支持的字段具体见文档说明 "
              required:
                - prompt
                - model
            examples: {}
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
                    title: 状态
                  created_at:
                    type: string
                    title: 任务创建的时间
                required:
                  - task_id
                  - status
                  - created_at
                x-apifox-orders:
                  - task_id
                  - status
                  - created_at
              example:
                task_id: "301504317665393"
                status: pending
                created_at: "2025-08-14T09:34:45.529818Z"
          headers: {}
          x-apifox-name: 成功
      security: []
      x-apifox-folder: 视频生成/通用接口/V2版本
      x-apifox-status: released
      x-run-in-apifox: https://app.apifox.com/web/project/4012774/apis/api-336214131-run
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
