'use strict';

const date = '2026-09-20';

function item(id, category, city, industries, importance, title, summary, facts, analysis) {
  return {
    _id: id, dataClass: 'SYNTHETIC', category, city, industries, importance, title, summary,
    publishDate: date, source: '合成素材 · ' + category,
    detail: '## 样例事实\n' + facts,
    analysis: '## 观察角度\n' + analysis
  };
}

const intel = [
  item('intel-policy-1', '政策', '全国', ['集成电路', '高端装备制造'], 'important', '先进制造服务试点公开征集',
    '合成政策范例说明试点征集、适用范围与材料清单。',
    '样例设定为公开征集通知，列明企业申报阶段和材料准备顺序。',
    '可从政策覆盖、落地时点和可验证材料三个方面跟踪。'),
  item('intel-policy-2', '政策', '成都', ['新型储能'], 'normal', '低碳园区公共服务申报窗口',
    '合成窗口信息用于说明申报周期和公开服务目录。',
    '样例园区公布公共服务清单，征集节能改造相关需求。',
    '先核对项目阶段，再核查适用范围。'),
  item('intel-peer-1', '同业', '上海', ['高端装备制造'], 'important', '同业展示产业链结算服务流程',
    '虚构同业案例描述订单核验、账款登记和结算信息回传。',
    '样例机构演示三个流程节点，仅提供公开流程描述作为观察材料。',
    '比较流程衔接和证据要求，有助于识别可独立复用的服务环节。'),
  item('intel-peer-2', '同业', '北京', ['人工智能'], 'normal', '研发企业服务专场的组织方式',
    '虚构同业案例说明研发服务专场的分组和咨询流程。',
    '样例机构按研发阶段组织企业咨询，公开介绍材料核验方式。',
    '将受理对象、协作机制和后续回访分别记录。'),
  item('intel-industry-1', '行业', '苏州', ['集成电路'], 'important', '合成微电子样例进入中试验证',
    '虚构扩建事件反映测试服务和后续供需对接的观察点。',
    '样例企业新增中试环节，验证封装流程并记录量产准备节点。',
    '跟踪技术成熟度和公开验证结果，再判断协作机会。'),
  item('intel-industry-2', '行业', '深圳', ['人工智能'], 'normal', '边缘视觉样例发布现场验证计划',
    '合成案例说明工业视觉在样例产线的评估流程。',
    '样例团队公开了测试场景、时间表和待核验指标。',
    '关注验证结果与实际部署条件的关联。'),
  item('intel-industry-3', '行业', '上海', ['生物医药'], 'normal', '合成公共实验平台发布共享目录',
    '虚构设施开放事件聚焦科研设备共享和测试排期。',
    '样例平台公布共享设备目录和排期安排，示意研发服务资源。',
    '跟踪开放范围，并区分实验协作和量产支持。')
];

const brief = {
  date, dataClass: 'SYNTHETIC',
  featured: {
    政策: ['intel-policy-1', 'intel-policy-2'],
    同业: ['intel-peer-1', 'intel-peer-2'],
    行业: ['intel-industry-1', 'intel-industry-2', 'intel-industry-3']
  },
  briefBullets: {
    政策: '观察先进制造与低碳园区的公开申报流程。',
    同业: '比较产业链结算流程与研发服务专场。',
    行业: '跟踪中试验证、边缘视觉与实验资源共享。'
  },
  synthCards: {
    政策: {
      title: '政策信息要看适用范围与落地时点',
      summary: '两项合成样例分别展示试点征集与公开服务窗口。',
      detail: '## 样例事实\n- 制造试点展示征集材料。\n- 园区窗口展示服务目录。',
      aiAnalysis: {
        总行管理层: '比较覆盖主体和政策执行节点，关注跨区域可比信息。',
        研究员: '记录政策工具、适用范围和公开时间，保留可回溯的来源。',
        营销团队: '按公开材料梳理可能的服务需求，先核对企业所处申报阶段。'
      }
    },
    同业: {
      title: '同业服务观察聚焦可验证的操作机制',
      summary: '合成案例覆盖产业链结算流程及研发企业服务组织。',
      detail: '## 样例事实\n- 结算流程分为核验、登记、回传。\n- 服务专场按研发阶段组织咨询。',
      aiAnalysis: {
        总行管理层: '比较不同机构的服务覆盖及协作成本。',
        研究员: '拆分流程节点，记录供需角色与可观察证据。',
        营销团队: '从公开流程识别对接对象和需进一步核实的服务环节。'
      }
    },
    行业: {
      title: '产业事件的不同阶段对应不同观察点',
      summary: '三个虚构案例集中在中试验证、现场测试及科研设施共享。',
      detail: '## 样例事实\n- 中试案例处于流程验证。\n- 现场测试待公布结果。\n- 共享平台按目录开放。',
      aiAnalysis: {
        总行管理层: '观察产业环节分布和生态协作机会。',
        研究员: '标注技术验证方式，区分研发节点和产业化进展。',
        营销团队: '结合阶段和公开资料安排合成跟进，优先核实服务需求。'
      }
    }
  }
};

const leads = [
  { _id: 'lead-chip', title: '合成微电子中试跟进', description: '核实公开样例中的中试节点和后续服务需求。',
    urgency: 'urgent', products: ['融资需求梳理', '产业生态对接'], subjectCompany: '合成微电子样例',
    hasChain: true, hasSasac: false, park: '', deadline: '2026-09-29', status: 'pending',
    sourceIntelId: 'intel-industry-1', intelTitle: intel[4].title, infoDate: date },
  { _id: 'lead-park', title: '合成园区服务目录核对', description: '梳理公开政策服务目录，准备后续沟通问题。',
    urgency: 'normal', products: ['政策服务对接'], subjectCompany: '合成园区样例',
    hasChain: false, hasSasac: false, park: '合成低碳园区', deadline: '2026-10-06', status: 'pending',
    sourceIntelId: 'intel-policy-2', intelTitle: intel[1].title, infoDate: date }
];

const todos = [
  { _id: 'todo-brief', title: '整理样例简报证据', targetOrg: '合成研究项目', deadline: '2026-10-08',
    location: '', remark: '对照简报合成来源整理要点。', products: [], sourceIntelId: 'intel-policy-1',
    sourceTitle: intel[0].title, createdAt: date, completed: false },
  { _id: 'todo-peer', title: '核对同业结算流程', targetOrg: '合成同业样例', deadline: '2026-09-26',
    location: '', remark: '按流程节点整理公开信息。', products: ['结算服务咨询'], sourceIntelId: 'intel-peer-1',
    sourceTitle: intel[2].title, createdAt: date, completed: false }
];

module.exports = { date, intel, brief, leads, todos };
