# Per-image OUTPUT-token cost estimates (excludes text/image input tokens and partial images)

Computed with a Python port (../oa_calc.py) of OpenAI's own docs calculator JS: https://developers.openai.com/_astro/GptImageTokenCalculator.react.CInWgHV9.js (raw copy: raw/js/calc.js), at $30 per 1M image output tokens (https://developers.openai.com/api/docs/pricing.md). Calculator treats Sunburst and Flare identically per generation. Cross-check: Ideogram's reseller table for GPT Image 2.5/2.6 at OpenAI list price (ideogram/api-pricing-tables-2026-12-08.md) shows matching-magnitude values incl. a small input share.

| model         | quality | 1024x1024          | 1024x1536          | 1536x1024          | 2048x2048           | 3840x2160           |
| ------------- | ------- | ------------------ | ------------------ | ------------------ | ------------------- | ------------------- |
| gpt-image-2   | low     | 196 tok = $0.0059  | 158 tok = $0.0047  | 158 tok = $0.0047  | 397 tok = $0.0119   | 371 tok = $0.0111   |
| gpt-image-2   | medium  | 1756 tok = $0.0527 | 1372 tok = $0.0412 | 1372 tok = $0.0412 | 3568 tok = $0.1070  | 3336 tok = $0.1001  |
| gpt-image-2   | high    | 7024 tok = $0.2107 | 5488 tok = $0.1646 | 5488 tok = $0.1646 | 14272 tok = $0.4282 | 13342 tok = $0.4003 |
| gpt-image-2.5 | low     | 196 tok = $0.0059  | 158 tok = $0.0047  | 158 tok = $0.0047  | 397 tok = $0.0119   | 371 tok = $0.0111   |
| gpt-image-2.5 | medium  | 439 tok = $0.0132  | 343 tok = $0.0103  | 343 tok = $0.0103  | 892 tok = $0.0268   | 865 tok = $0.0260   |
| gpt-image-2.5 | high    | 1756 tok = $0.0527 | 1372 tok = $0.0412 | 1372 tok = $0.0412 | 3568 tok = $0.1070  | 3336 tok = $0.1001  |
| gpt-image-2.5 | xhigh   | 3122 tok = $0.0937 | 2459 tok = $0.0738 | 2459 tok = $0.0738 | 6343 tok = $0.1903  | 5930 tok = $0.1779  |
| gpt-image-2.5 | max     | 7024 tok = $0.2107 | 5488 tok = $0.1646 | 5488 tok = $0.1646 | 14272 tok = $0.4282 | 13342 tok = $0.4003 |
| gpt-image-2.6 | low     | 824 tok = $0.0247  | 664 tok = $0.0199  | 664 tok = $0.0199  | 1668 tok = $0.0500  | 1559 tok = $0.0468  |
| gpt-image-2.6 | medium  | 1449 tok = $0.0435 | 1132 tok = $0.0340 | 1132 tok = $0.0340 | 2944 tok = $0.0883  | 2855 tok = $0.0857  |
| gpt-image-2.6 | high    | 1756 tok = $0.0527 | 1372 tok = $0.0412 | 1372 tok = $0.0412 | 3568 tok = $0.1070  | 3336 tok = $0.1001  |
| gpt-image-2.6 | xhigh   | 3122 tok = $0.0937 | 2459 tok = $0.0738 | 2459 tok = $0.0738 | 6343 tok = $0.1903  | 5930 tok = $0.1779  |
| gpt-image-2.6 | max     | 7024 tok = $0.2107 | 5488 tok = $0.1646 | 5488 tok = $0.1646 | 14272 tok = $0.4282 | 13342 tok = $0.4003 |
