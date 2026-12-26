import UIKit

/// 玻璃质感卡片：半透明白玻璃 + 左上光斑 + 顶部渐变高光 + 内圈亮边 + 外圈柔光。
/// 圆角用连续曲线（squircle），比普通圆角更圆润。
final class GlassCard: UIView {
    private let fillLayer = CAGradientLayer()
    private let sheenLayer = CAGradientLayer()
    private let strokeLayer = CAShapeLayer()

    var cornerRadius: CGFloat = 34 {
        didSet { setNeedsLayout() }
    }
    /// 玻璃体的通透程度
    var fillAlpha: CGFloat = 0.34 {
        didSet { applyTheme() }
    }
    var glossAlpha: CGFloat = 0.62 {
        didSet { applyTheme() }
    }

    init(radius: CGFloat = 34, fill: CGFloat = 0.34) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        cornerRadius = radius
        fillAlpha = fill
        backgroundColor = .clear
        layer.cornerRadius = radius
        layer.cornerCurve = .continuous
        // 外圈柔光：玻璃浮在底上的那层晕
        layer.shadowColor = ThemeStore.current.buttonShadow.cgColor
        layer.shadowOpacity = 0.18
        layer.shadowRadius = 24
        layer.shadowOffset = CGSize(width: 0, height: 12)

        fillLayer.cornerCurve = .continuous
        fillLayer.masksToBounds = true
        layer.addSublayer(fillLayer)

        sheenLayer.type = .radial
        sheenLayer.startPoint = CGPoint(x: 0.16, y: -0.05)
        sheenLayer.endPoint = CGPoint(x: 0.86, y: 0.86)
        sheenLayer.masksToBounds = true
        layer.addSublayer(sheenLayer)

        strokeLayer.fillColor = UIColor.clear.cgColor
        layer.addSublayer(strokeLayer)

        applyTheme()
    }
    required init?(coder: NSCoder) { fatalError(CWL("不支持从 Storyboard 创建玻璃卡片")) }

    func applyTheme() {
        let theme = ThemeStore.current
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        // 玻璃体：上亮下暗，像一块有厚度的磨砂板
        fillLayer.colors = [UIColor.white.withAlphaComponent(min(0.92, fillAlpha + 0.26)).cgColor,
                            UIColor.white.withAlphaComponent(fillAlpha).cgColor,
                            UIColor.white.withAlphaComponent(max(0.06, fillAlpha * 0.42)).cgColor]
        fillLayer.locations = [0, 0.55, 1]
        // 左上角那团光斑，让玻璃「反光」
        sheenLayer.colors = [ UIColor.white.withAlphaComponent(min(1, glossAlpha * 0.66)).cgColor,
                              UIColor.white.withAlphaComponent(glossAlpha * 0.16).cgColor,
                              UIColor.clear.cgColor ]
        sheenLayer.locations = [0, 0.45, 1]
        strokeLayer.strokeColor = UIColor.white.withAlphaComponent(0.78).cgColor
        layer.shadowColor = theme.buttonShadow.cgColor
        CATransaction.commit()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fillLayer.frame = bounds
        fillLayer.cornerRadius = cornerRadius
        sheenLayer.frame = bounds
        sheenLayer.cornerRadius = cornerRadius
        strokeLayer.frame = bounds
        strokeLayer.path = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5),
                                        cornerRadius: max(0, cornerRadius - 0.5)).cgPath
        strokeLayer.lineWidth = 1
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: cornerRadius).cgPath
        CATransaction.commit()
    }
}

/// 主页那颗「启动本机 CarPlay」大药丸：粉雾玻璃渐变 + 顶部高光 + 内圈亮边 + 外圈柔光。
final class PinkGlassButton: UIButton {
    private let fill = CAGradientLayer()
    private let gloss = CAGradientLayer()
    private let rim = CAShapeLayer()
    private let pillLabel = UILabel()
    private let pillArrow = UIImageView(image: UIImage(systemName: "arrow.right",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)))

    override init(frame: CGRect) {
        super.init(frame: frame)
        translatesAutoresizingMaskIntoConstraints = false
        layer.shadowColor = ThemeStore.current.buttonShadow.cgColor
        layer.shadowOpacity = 0.38
        layer.shadowRadius = 26
        layer.shadowOffset = CGSize(width: 0, height: 14)

        let theme = ThemeStore.current
        fill.colors = [theme.buttonTop.cgColor, theme.buttonMid.cgColor, theme.buttonDeep.cgColor]
        fill.locations = [0, 0.55, 1]
        fill.startPoint = CGPoint(x: 0.15, y: 0)
        fill.endPoint = CGPoint(x: 0.85, y: 1)
        fill.masksToBounds = true
        layer.insertSublayer(fill, at: 0)

        gloss.colors = [UIColor.white.withAlphaComponent(0.62).cgColor,
                        UIColor.white.withAlphaComponent(0.22).cgColor,
                        UIColor.white.withAlphaComponent(0.05).cgColor]
        gloss.locations = [0, 0.42, 1]
        gloss.startPoint = CGPoint(x: 0.5, y: 0)
        gloss.endPoint = CGPoint(x: 0.5, y: 1)
        gloss.masksToBounds = true
        layer.insertSublayer(gloss, at: 1)

        rim.fillColor = UIColor.clear.cgColor
        rim.strokeColor = UIColor.white.withAlphaComponent(0.72).cgColor
        rim.lineWidth = 1.5
        layer.insertSublayer(rim, at: 2)

        pillLabel.translatesAutoresizingMaskIntoConstraints = false
        pillLabel.font = .systemFont(ofSize: 19, weight: .semibold)
        pillLabel.textColor = .white
        pillLabel.textAlignment = .center
        pillLabel.isUserInteractionEnabled = false
        pillArrow.translatesAutoresizingMaskIntoConstraints = false
        pillArrow.tintColor = .white
        pillArrow.contentMode = .scaleAspectFit
        pillArrow.isUserInteractionEnabled = false
        addSubview(pillLabel)
        addSubview(pillArrow)
        NSLayoutConstraint.activate([
            pillLabel.centerXAnchor.constraint(equalTo: centerXAnchor, constant: -11),
            pillLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
            pillArrow.leadingAnchor.constraint(equalTo: pillLabel.trailingAnchor, constant: 10),
            pillArrow.centerYAnchor.constraint(equalTo: centerYAnchor),
            pillArrow.widthAnchor.constraint(equalToConstant: 18)
        ])
        pillLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        addTarget(self, action: #selector(touchDown), for: [.touchDown, .touchDragEnter])
        addTarget(self, action: #selector(touchUp), for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
    }
    required init?(coder: NSCoder) { fatalError(CWL("不支持从 Storyboard 创建玻璃按钮")) }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fill.frame = bounds
        fill.cornerRadius = bounds.height / 2
        gloss.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.height * 0.58)
        gloss.cornerRadius = bounds.height / 2
        rim.frame = bounds
        rim.path = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.75, dy: 0.75),
                                cornerRadius: bounds.height / 2).cgPath
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: bounds.height / 2).cgPath
        CATransaction.commit()
        layer.cornerRadius = bounds.height / 2
        layer.cornerCurve = .continuous
        layer.borderWidth = 0
    }

    /// 换主题时重刷渐变与投影
    func applyTheme() {
        let theme = ThemeStore.current
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fill.colors = [theme.buttonTop.cgColor, theme.buttonMid.cgColor, theme.buttonDeep.cgColor]
        CATransaction.commit()
        layer.shadowColor = theme.buttonShadow.cgColor
    }

    /// 统一改文案
    func setPillTitle(_ text: String) {
        pillLabel.text = text
        accessibilityLabel = text
    }

    @objc private func touchDown() {
        UIView.animate(withDuration: 0.12) { self.transform = CGAffineTransform(scaleX: 0.98, y: 0.98) }
    }
    @objc private func touchUp() {
        UIView.animate(withDuration: 0.18) { self.transform = .identity }
    }
}

/// 圆形玻璃小按钮（主页右上角的主题键 / 齿轮）：玻璃球 + 内圈亮边 + 柔光。
final class GlassIconButton: UIButton {
    private let fill = CAGradientLayer()
    private let rim = CAShapeLayer()

    init(symbol: String, pointSize: CGFloat = 19) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        fill.colors = [UIColor.white.withAlphaComponent(0.72).cgColor,
                       UIColor.white.withAlphaComponent(0.30).cgColor,
                       UIColor.white.withAlphaComponent(0.46).cgColor]
        fill.locations = [0, 0.6, 1]
        fill.startPoint = CGPoint(x: 0.5, y: 0)
        fill.endPoint = CGPoint(x: 0.5, y: 1)
        layer.insertSublayer(fill, at: 0)

        rim.fillColor = UIColor.clear.cgColor
        rim.strokeColor = UIColor.white.withAlphaComponent(0.82).cgColor
        rim.lineWidth = 1
        layer.insertSublayer(rim, at: 1)

        layer.shadowColor = ThemeStore.current.buttonShadow.cgColor
        layer.shadowOpacity = 0.16
        layer.shadowRadius = 14
        layer.shadowOffset = CGSize(width: 0, height: 7)
        setImage(UIImage(systemName: symbol,
                         withConfiguration: UIImage.SymbolConfiguration(pointSize: pointSize, weight: .semibold)),
                 for: .normal)
        tintColor = UIColor(red: 0.227, green: 0.165, blue: 0.180, alpha: 0.62)
        widthAnchor.constraint(equalToConstant: 44).isActive = true
        heightAnchor.constraint(equalToConstant: 44).isActive = true
    }
    required init?(coder: NSCoder) { fatalError(CWL("不支持从 Storyboard 创建玻璃按钮")) }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fill.frame = bounds
        fill.cornerRadius = bounds.height / 2
        rim.frame = bounds
        rim.path = UIBezierPath(ovalIn: bounds.insetBy(dx: 0.5, dy: 0.5)).cgPath
        layer.cornerRadius = bounds.height / 2
        layer.cornerCurve = .continuous
        layer.shadowPath = UIBezierPath(ovalIn: bounds).cgPath
        CATransaction.commit()
    }

    func setSymbol(_ symbol: String, tint: UIColor, pointSize: CGFloat = 19) {
        setImage(UIImage(systemName: symbol,
                         withConfiguration: UIImage.SymbolConfiguration(pointSize: pointSize, weight: .semibold)),
                 for: .normal)
        tintColor = tint
        layer.shadowColor = tint.withAlphaComponent(0.55).cgColor
    }
}

/// 状态行右侧的小胶囊「已连接 / 未连接」
final class StatusBadge: UIView {
    private let label = UILabel()
    private let check = UIImageView()
    private var isOn = false

    init() {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        layer.cornerRadius = 15
        layer.cornerCurve = .continuous
        label.translatesAutoresizingMaskIntoConstraints = false
        label.font = .systemFont(ofSize: 13, weight: .semibold)
        label.setContentCompressionResistancePriority(.required, for: .horizontal)
        check.translatesAutoresizingMaskIntoConstraints = false
        check.image = UIImage(systemName: "checkmark.circle.fill",
                              withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .bold))
        check.contentMode = .scaleAspectFit
        addSubview(label)
        addSubview(check)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
            check.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 5),
            check.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            check.centerYAnchor.constraint(equalTo: centerYAnchor),
            check.widthAnchor.constraint(equalToConstant: 14),
            heightAnchor.constraint(equalToConstant: 30)
        ])
        setContentCompressionResistancePriority(.required, for: .horizontal)
        setContentHuggingPriority(.required, for: .horizontal)
        set(on: false, text: CWL("未连接"))
    }
    required init?(coder: NSCoder) { fatalError(CWL("不支持从 Storyboard 创建状态胶囊")) }

    func set(on: Bool, text: String) {
        label.text = text
        isOn = on
        applyTheme()
    }

    /// 换主题时重刷胶囊配色（保留当前连接状态）
    func applyTheme() {
        let theme = ThemeStore.current
        if isOn {
            backgroundColor = theme.accent.withAlphaComponent(0.92)
            label.textColor = .white
            check.tintColor = .white
            check.isHidden = false
        } else {
            backgroundColor = UIColor.white.withAlphaComponent(0.55)
            label.textColor = theme.text.withAlphaComponent(0.52)
            check.isHidden = true
        }
        // 隐藏勾号时让右侧内边距收回来
        setNeedsLayout()
    }
}

// 纯色底 + 直边折面背景（原来在 FacetBackdrop.swift，为避免改 pbxproj 并到这里）
// SPDX-License-Identifier: GPL-3.0-or-later

/// 纯色棱角背景。
/// 设计稿那种底子：一整块平涂的粉色，顶上几块直线裁出来的折面（山脊/斜切），
/// 不用照片、不做模糊、不铺渐变。全部用 Bezier 现场画，任何尺寸都是硬边。
final class FacetBackdropView: UIView {
    private var theme: PandaTheme = ThemeStore.current
    /// 折面带的高度系数：设置页顶部空间少，用 0.7 让棱角集中在页头
    var bandScale: CGFloat = 1 {
        didSet { setNeedsDisplay() }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isOpaque = true
        backgroundColor = theme.facetBase
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    /// 换主题只换色板，几何不动。
    func apply(_ theme: PandaTheme) {
        guard theme != self.theme else { return }
        self.theme = theme
        backgroundColor = theme.facetBase
        setNeedsDisplay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let w = bounds.width, h = bounds.height
        guard w > 0, h > 0 else { return }
        // 平涂底色
        theme.facetBase.setFill()
        ctx.fill(bounds)
        // 折面：直线连出来的多边形，边缘是全硬边，不做柔化
        for facet in theme.facets {
            let points = facet.points
            guard points.count >= 3 else { continue }
            let path = UIBezierPath()
            path.move(to: CGPoint(x: points[0].x * w, y: points[0].y * bandScale * h))
            for point in points.dropFirst() {
                path.addLine(to: CGPoint(x: point.x * w, y: point.y * bandScale * h))
            }
            path.close()
            facet.color.setFill()
            path.fill()
        }
    }
}
