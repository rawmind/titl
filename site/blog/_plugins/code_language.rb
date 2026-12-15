Jekyll::Hooks.register [:posts, :pages], :post_render do |doc|
  next unless doc.output_ext == '.html'

  doc.output = doc.output.gsub(/<div class="language-([\w+-]+) highlighter-rouge">/) do
    %(<div class="language-#{Regexp.last_match(1)} highlighter-rouge" data-lang="#{Regexp.last_match(1)}">)
  end
end
