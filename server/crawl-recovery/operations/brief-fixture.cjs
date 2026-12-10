'use strict';

const { CATEGORIES, ROLES, check } = require('../brief/contracts.cjs');

const categoryGuide = {
  政策: '聚焦发布主体、政策工具、适用范围、时点及落实条件。区分已经生效与拟议方向。',
  同业: '说明机构、实际服务动作、机制及客群。区分公开可借鉴做法与未经证实的成效。',
  行业: '围绕实际事件、产业链位置及可观察变化。跨不相关行业时分组呈现，不牵强合并。'
};

function briefDispatch(method, category) {
  if (method === 'rankCategory') return {
    model: 'qwen-plus', maxTokens: 1000, temperature: 0.1,
    instructions: '将重要性初排的候选按价值重新排序，同一事件留最有信息的一条。行业剔除泛标签，有热点候选时前五保留至少一条。返回去重后最多十条的候选序号。'
  };
  if (method === 'generateBullets') return {
    model: 'qwen-plus', maxTokens: 400, temperature: 0.2,
    instructions: '根据政策、同业、行业各综合卡摘要，各写一句最多40中文字符的简报要点，只浓缩既有变化。没有有效综合卡的类别留空。'
  };
  return {
    model: 'deepseek-v4-pro', maxTokens: 5000, temperature: 0.3, thinking: false,
    instructions: [
      '以科创金融简报编辑身份综合精选，只将来源中有依据的事实写入正文。',
      '围绕主线重新组织证据，合并重复、对比差异。标题最多25字，摘要最多200字，事实正文最多1000字。',
      categoryGuide[category],
      '同一响应独立写三个约300字的视角。总行管理层关注战略、投放与风险，研究员关注逻辑和跟踪变量，营销团队关注客群、场景和介入方向。',
      'SimBank 仅为模拟科创金融专业背景。不得把背景内容当作报道事实或授信承诺。'
    ].join('\n')
  };
}

const syntheticBrief = Object.freeze({
  dataClass: 'SYNTHETIC',
  read(method, payload) {
    if (method === 'rankCategory') return { keep: payload.candidates.map((_, index) => index) };
    if (method === 'generateBullets') return {
      bullets: Object.fromEntries(CATEGORIES.map(cat => [cat, payload.synthCards[cat] ? '合成要点 · ' + cat : ''])),
      sourceIds: Object.fromEntries(CATEGORIES.map(cat => [cat, payload.featured[cat].map(row => row._id)]))
    };
    const { category, items, contract, roles } = payload;
    check(roles?.join() === ROLES.join(), 'SYNTHETIC_ROLES_REQUIRED');
    return {
      title: '合成' + category + '简报',
      summary: items.map(row => row.title).join('、'),
      detail: items.map(row => row.summary).join('\n'),
      sourceIds: items.map(row => row._id),
      facts: Object.fromEntries(contract.facts.map(key => [key, '合成证据 · ' + key])),
      assessment: Object.fromEntries(contract.checks.map(key => [key, true])),
      aiAnalysis: Object.fromEntries(roles.map(role => [role, '合成角色分析 · ' + role]))
    };
  }
});

module.exports = { briefDispatch, syntheticBrief };
